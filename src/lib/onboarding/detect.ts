import type { Stats } from "node:fs";
import { lstat, readdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { BadRequestError } from "@/lib/api/errors";
import { freeStudioPath } from "@/lib/api/studio-dir";
import type { TargetConfig } from "@/lib/config/target-config";
import type { Runner } from "@/lib/evidence/git";
import { detectFacts, probeRemote, probeTools } from "@/lib/onboarding/facts";
import {
  type CandidateKind,
  type RawCandidate,
  classifyFiles,
  walkRepo,
} from "@/lib/onboarding/walk";

export type { CandidateKind } from "@/lib/onboarding/walk";

/** A run method found in the target repo, for the user to confirm or reject. */
export interface Candidate {
  kind: CandidateKind;
  path: string;
  tracked: boolean;
  note: string;
}

/** A partial target configuration proposed by detection, pending user confirmation. */
export type DraftConfig = Partial<TargetConfig> & {
  candidates: Candidate[];
  ambiguities: string[];
  instructionImports?: string[];
};

type Orchestration = TargetConfig["orchestration"];
type ContainerEngine = TargetConfig["containerEngine"];

/** The repo root as given (resolved) and with every symlink resolved. */
interface RepoRoot {
  path: string;
  real: string;
}

type FileCheck = { ok: true; real: string } | { ok: false; reason: string };

/** The orchestration detection proposes, if any, and the lines the user must confirm. */
type Chosen = { orchestration?: Orchestration; notes: string[] };

const INSTRUCTION_FILES = [".claude/CLAUDE.md", "CLAUDE.md", "AGENTS.md", ".cursorrules"];
const NEW_INSTRUCTION_FILE = "CLAUDE.md";
const HOOKS_FILE = ".claude/settings.local.json";
const IMPORT_TOKEN = /(?:^|\s)@(\S+)/g;
/** Fenced blocks and code spans, where Claude Code does not evaluate `@path` imports. */
const CODE = /```[\s\S]*?```|`[^`\n]*`/g;
const TRAILING_PUNCTUATION = /[.,;:!?)\]'"]+$/;
/** `scope/name` with nothing after the name: an npm package, not a file. */
const PACKAGE_LIKE = /^[^/]+\/[^/.]+$/;
const LS_FILES_ARGS = ["-c", "core.fsmonitor=false", "ls-files", "-z"];
const PLURAL: Record<Exclude<CandidateKind, "compose" | "no-runtime">, string> = {
  dockerfile: "Dockerfiles",
  "dev-script": "dev scripts",
  "package-task": "package.json tasks",
  "makefile-task": "Makefile targets",
};

const MISSING_CODES = new Set(["ENOENT", "ENOTDIR"]);

async function statOrMissing(path: string, follow: boolean): Promise<Stats | undefined> {
  try {
    return await (follow ? stat(path) : lstat(path));
  } catch (error) {
    if (MISSING_CODES.has((error as NodeJS.ErrnoException).code ?? "")) {
      return undefined;
    }
    throw new Error(`cannot stat ${path}: ${String(error)}`, { cause: error });
  }
}

async function isDirectory(path: string, follow: boolean): Promise<boolean> {
  return (await statOrMissing(path, follow))?.isDirectory() ?? false;
}

function isInside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/**
 * Checks that `full` is a regular file inside the repo before anything reads it.
 *
 * Rejects a final component that is a symlink, and a path whose real location
 * (after resolving symlinked parent directories) is outside the repo's real root.
 */
async function checkRepoFile(repo: RepoRoot, full: string): Promise<FileCheck> {
  const info = await statOrMissing(full, false);
  if (info === undefined) {
    return { ok: false, reason: "missing" };
  }
  if (info.isSymbolicLink()) {
    return { ok: false, reason: "a symlink" };
  }
  if (!info.isFile()) {
    return { ok: false, reason: "not a regular file" };
  }
  const real = await realpath(full);
  return isInside(repo.real, real) ? { ok: true, real } : { ok: false, reason: "outside the repo" };
}

async function trackedFiles(repo: string, run: Runner): Promise<Set<string> | string> {
  const result = await run("git", ["-C", repo, ...LS_FILES_ARGS]);
  if (result.code !== 0) {
    const firstLine = result.stderr.trim().split("\n")[0] ?? "";
    return `git ls-files failed (code ${result.code}: ${firstLine}); tracked status unknown`;
  }
  return new Set(result.stdout.split("\0").filter((path) => path !== ""));
}

function toCandidate(raw: RawCandidate, tracked: boolean): Candidate {
  const base = { kind: raw.kind, path: raw.path, tracked };
  if (raw.kind === "compose" && !tracked) {
    return { ...base, note: "untracked compose file; self-host or local-only stack?" };
  }
  return { ...base, note: `${tracked ? "tracked" : "untracked"} ${raw.what}` };
}

function runMethodAmbiguities(raws: RawCandidate[]): string[] {
  const lines: string[] = [];
  const compose = raws.filter((c) => c.kind === "compose");
  if (compose.length > 1) {
    const list = compose.map((c) => c.ref).join(", ");
    lines.push(`multiple compose files: ${list}; confirm which run method applies`);
  }
  for (const [kind, plural] of Object.entries(PLURAL)) {
    const ofKind = raws.filter((c) => c.kind === kind);
    if (ofKind.length > 1) {
      const list = ofKind.map((c) => c.ref).join(", ");
      lines.push(`multiple ${plural}: ${list}; confirm which run method applies`);
    }
  }
  if (compose.length === 0 && raws.length > 0) {
    const list = raws.map((c) => `${c.kind} ${c.ref}`).join(", ");
    lines.push(`no compose file found; no adapter exists yet for ${list}; confirm the run method`);
  }
  return lines;
}

function soleCompose(candidates: Candidate[]): Candidate | undefined {
  const compose = candidates.filter((c) => c.kind === "compose");
  return compose.length === 1 ? compose[0] : undefined;
}

/**
 * Normalizes a name the way compose does for a default project name: lowercase, every
 * character outside `[a-z0-9_-]` replaced with `-`, and leading characters dropped until
 * it starts with a letter or digit. May return an empty string.
 */
function composeProjectName(name: string): string {
  return name
    .toLowerCase()
    .replaceAll(/[^a-z0-9_-]/g, "-")
    .replace(/^[^a-z0-9]+/, "");
}

function composeChoice(repoPath: string, compose: Candidate, others: Candidate[]): Chosen {
  const dir = basename(dirname(join(repoPath, compose.path)));
  const project = composeProjectName(dir);
  const notes: string[] = [];
  if (project === "") {
    notes.push(
      `no compose project name can be derived from directory ${JSON.stringify(dir)}; set ` +
        "orchestration.handle.project",
    );
  } else {
    notes.push(
      `compose project name ${JSON.stringify(project)} is a guess (compose default; a ` +
        "top-level name: key overrides it); confirm",
    );
  }
  if (others.length > 0) {
    const list = [...new Set(others.map((c) => `${c.kind} ${c.path}`))].join(", ");
    notes.push(`chose compose ${compose.path}; other run methods found: ${list}; confirm`);
  }
  const handle = project === "" ? { file: compose.path } : { file: compose.path, project };
  return { orchestration: { adapter: "compose", handle }, notes };
}

function chooseOrchestration(repoPath: string, candidates: Candidate[]): Chosen {
  if (candidates.length === 1 && candidates[0]?.kind === "no-runtime") {
    return { orchestration: { adapter: "no-runtime", handle: {} }, notes: [] };
  }
  const only = soleCompose(candidates);
  if (only === undefined) return { notes: [] };
  const others = candidates.filter((c) => c.kind !== "compose");
  return composeChoice(repoPath, only, others);
}

async function detectEngine(run: Runner): Promise<ContainerEngine | undefined> {
  const [podman, docker] = await Promise.all([
    run("podman", ["--version"]),
    run("docker", ["--version"]),
  ]);
  if (podman.code === 0) {
    return "podman";
  }
  return docker.code === 0 ? "docker" : undefined;
}

async function resolveImport(
  repo: RepoRoot,
  fromDir: string,
  target: string,
): Promise<string | undefined> {
  const full = resolve(fromDir, target);
  const check = await checkRepoFile(repo, full);
  return check.ok ? relative(repo.real, check.real).split(sep).join("/") : undefined;
}

/**
 * The `@path` tokens Claude Code would try to import from an instruction file: every
 * whitespace-led `@word` outside code spans and fenced blocks, with sentence punctuation
 * after it dropped, each once.
 */
export function importTargets(text: string): string[] {
  const targets: string[] = [];
  for (const match of text.replaceAll(CODE, " ").matchAll(IMPORT_TOKEN)) {
    const target = (match[1] ?? "").replace(TRAILING_PUNCTUATION, "");
    if (target !== "" && !targets.includes(target)) targets.push(target);
  }
  return targets;
}

function unresolvedLine(target: string): string {
  const line = `unresolved @import: @${target}`;
  if (!PACKAGE_LIKE.test(target)) return line;
  return (
    `${line} (looks like a package name; Claude Code reads an @path in prose as an import, ` +
    "so write it in backticks)"
  );
}

async function instructionImports(
  repo: RepoRoot,
  file: string,
  realFile: string,
): Promise<{ imports: string[]; unresolved: string[] }> {
  const text = await readFile(realFile, "utf8");
  const fromDir = dirname(join(repo.path, file));
  const imports: string[] = [];
  const unresolved: string[] = [];
  for (const target of importTargets(text)) {
    const resolved = await resolveImport(repo, fromDir, target);
    if (resolved === undefined) {
      unresolved.push(unresolvedLine(target));
    } else if (!imports.includes(resolved)) {
      imports.push(resolved);
    }
  }
  return { imports, unresolved };
}

async function presentInstructionFiles(repo: RepoRoot): Promise<string[]> {
  const present: string[] = [];
  for (const candidate of INSTRUCTION_FILES) {
    // The path is in a target repo chosen at runtime, not a project file to trace.
    const path = join(/*turbopackIgnore: true*/ repo.path, candidate);
    if ((await statOrMissing(path, false)) !== undefined) {
      present.push(candidate);
    }
  }
  return present;
}

async function detectInstructions(
  repo: RepoRoot,
): Promise<Partial<DraftConfig> & { notes: string[]; existed: boolean }> {
  const [file, ...others] = await presentInstructionFiles(repo);
  if (file === undefined) {
    const tried = INSTRUCTION_FILES.join(", ");
    const note =
      `no agent instruction file found (looked for ${tried}); ` +
      `${NEW_INSTRUCTION_FILE} will be created`;
    return { agentInstructionFile: NEW_INSTRUCTION_FILE, notes: [note], existed: false };
  }
  const notes: string[] = [];
  if (others.length > 0) {
    notes.push(`multiple agent instruction files: using ${file}; also found ${others.join(", ")}`);
  }
  const check = await checkRepoFile(repo, join(repo.path, file));
  if (!check.ok) {
    notes.push(`instruction file ${file} is ${check.reason}; refusing to read it`);
    return { notes, existed: true };
  }
  const { imports, unresolved } = await instructionImports(repo, file, check.real);
  notes.push(...unresolved);
  return { agentInstructionFile: file, instructionImports: imports, notes, existed: true };
}

async function detectCandidates(
  repo: string,
  run: Runner,
): Promise<{ candidates: Candidate[]; notes: string[]; tracked: Set<string> }> {
  const [walked, tracked] = await Promise.all([walkRepo(repo), trackedFiles(repo, run)]);
  const { candidates: raws, problems } = await classifyFiles(repo, walked.files);
  const notes = [...walked.problems, ...problems, ...runMethodAmbiguities(raws)];
  if (typeof tracked === "string") {
    notes.push(tracked);
  }
  const isTracked = (path: string): boolean => typeof tracked !== "string" && tracked.has(path);
  const candidates = raws.map((raw) => toCandidate(raw, isTracked(raw.path)));
  const only = soleCompose(candidates);
  if (only !== undefined && !only.tracked) {
    notes.push(`compose file ${only.path} is untracked; confirm it is the intended run method`);
  }
  if (candidates.length === 0) {
    const note = "no run method detected; evaluation runs without a stack";
    candidates.push({ kind: "no-runtime", path: "", tracked: false, note });
  }
  return { candidates, notes, tracked: typeof tracked === "string" ? new Set() : tracked };
}

/**
 * Inspects a target repo and proposes a draft configuration for the user to confirm.
 *
 * Detection never silently picks between competing run methods: more than one
 * candidate of a kind, or a run method with no adapter, becomes an ambiguity line
 * and leaves `orchestration` undefined. The instruction file and its `@import`
 * targets are read only when they are regular files (not symlinks) whose real
 * location is inside the repo; anything else is reported as an ambiguity.
 *
 * When no instruction file exists the draft proposes `CLAUDE.md`, to be created. A sole
 * compose file's project name is compose's own default (the normalized name of the
 * directory holding the file) and is always flagged as a guess.
 *
 * Args:
 *   repoPath: Path to the target repo; the draft's `repoPath` is its resolved absolute form.
 *   run: Process runner used for `git ls-files`, container-engine, tool and remote probes.
 *   now: Clock for the `detectedAt` timestamp.
 *
 * Returns:
 *   The draft: candidates, ambiguities, the detected facts, and every field detection could fill.
 *   `id` and `task` are always left for the user.
 *
 * Throws:
 *   BadRequestError (a 400) naming `repoPath` when it does not exist or is not a directory.
 */
export async function detectTarget(
  repoPath: string,
  run: Runner,
  now: () => Date = () => new Date(),
): Promise<DraftConfig> {
  const path = resolve(repoPath);
  if (!(await isDirectory(path, true))) {
    throw new BadRequestError(`repoPath ${repoPath} does not exist or is not a directory`);
  }
  const repo: RepoRoot = { path, real: await realpath(path) };
  const [found, instructions, containerEngine, tools, originRemote, rootEntries] =
    await Promise.all([
      detectCandidates(path, run),
      detectInstructions(repo),
      detectEngine(run),
      probeTools(run),
      probeRemote(path, run),
      readdir(path).catch(() => []),
    ]);
  const { notes: instructionNotes, existed, ...instructionFields } = instructions;
  const { orchestration, notes: orchestrationNotes } = chooseOrchestration(path, found.candidates);
  const ambiguities = [...found.notes, ...orchestrationNotes, ...instructionNotes];
  if (containerEngine === undefined) {
    ambiguities.push("no container engine found");
  }
  const detected = await detectFacts({
    repoPath: path,
    rootEntries,
    tracked: found.tracked,
    candidates: found.candidates,
    orchestration,
    instructionFile: {
      path: instructionFields.agentInstructionFile ?? NEW_INSTRUCTION_FILE,
      existed,
    },
    tools,
    originRemote,
    now,
  });
  return {
    repoPath: path,
    studioPath: await freeStudioPath(path),
    usage: "run-from-studio",
    label: basename(path),
    readiness: [],
    commandAllowlist: [],
    ...instructionFields,
    hooksFile: HOOKS_FILE,
    ...(orchestration === undefined ? {} : { orchestration }),
    ...(containerEngine === undefined ? {} : { containerEngine }),
    candidates: found.candidates,
    ambiguities,
    detected,
  };
}
