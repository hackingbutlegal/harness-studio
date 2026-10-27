import type { Stats } from "node:fs";
import { lstat, readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import type { TargetConfig } from "@/lib/config/target-config";
import type { Runner } from "@/lib/evidence/git";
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

const INSTRUCTION_FILES = [".claude/CLAUDE.md", "CLAUDE.md", "AGENTS.md", ".cursorrules"];
const IMPORT_TOKEN = /(?:^|\s)@(\S+)/g;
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

function chooseOrchestration(candidates: Candidate[], project: string): Orchestration | undefined {
  if (candidates.length === 1 && candidates[0]?.kind === "no-runtime") {
    return { adapter: "no-runtime", handle: {} };
  }
  const only = soleCompose(candidates);
  return only === undefined
    ? undefined
    : { adapter: "compose", handle: { file: only.path, project } };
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

async function instructionImports(
  repo: RepoRoot,
  file: string,
  realFile: string,
): Promise<{ imports: string[]; unresolved: string[] }> {
  const text = await readFile(realFile, "utf8");
  const fromDir = dirname(join(repo.path, file));
  const imports: string[] = [];
  const unresolved: string[] = [];
  for (const match of text.matchAll(IMPORT_TOKEN)) {
    const target = match[1] ?? "";
    const resolved = await resolveImport(repo, fromDir, target);
    if (resolved === undefined) {
      unresolved.push(`unresolved @import: @${target}`);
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
): Promise<Partial<DraftConfig> & { notes: string[] }> {
  const [file, ...others] = await presentInstructionFiles(repo);
  if (file === undefined) {
    const tried = INSTRUCTION_FILES.join(", ");
    return { notes: [`no agent instruction file found (looked for ${tried})`] };
  }
  const notes: string[] = [];
  if (others.length > 0) {
    notes.push(`multiple agent instruction files: using ${file}; also found ${others.join(", ")}`);
  }
  const check = await checkRepoFile(repo, join(repo.path, file));
  if (!check.ok) {
    notes.push(`instruction file ${file} is ${check.reason}; refusing to read it`);
    return { notes };
  }
  const { imports, unresolved } = await instructionImports(repo, file, check.real);
  notes.push(...unresolved);
  return { agentInstructionFile: file, instructionImports: imports, notes };
}

async function detectCandidates(
  repo: string,
  run: Runner,
): Promise<{ candidates: Candidate[]; notes: string[] }> {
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
  return { candidates, notes };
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
 * Args:
 *   repoPath: Absolute path to the target repo, returned unchanged as `repoPath`.
 *   run: Process runner used for `git ls-files` and container-engine probes.
 *
 * Returns:
 *   The draft: candidates, ambiguities, and every field detection could fill.
 *   `id` and `task` are always left for the user.
 *
 * Throws:
 *   Error naming `repoPath` when it does not exist or is not a directory.
 */
export async function detectTarget(repoPath: string, run: Runner): Promise<DraftConfig> {
  const path = resolve(repoPath);
  if (!(await isDirectory(path, true))) {
    throw new Error(`repoPath ${repoPath} does not exist or is not a directory`);
  }
  const repo: RepoRoot = { path, real: await realpath(path) };
  const label = basename(path);
  const [found, instructions, containerEngine, hasClaudeDir] = await Promise.all([
    detectCandidates(path, run),
    detectInstructions(repo),
    detectEngine(run),
    isDirectory(join(path, ".claude"), false),
  ]);
  const { notes: instructionNotes, ...instructionFields } = instructions;
  const ambiguities = [...found.notes, ...instructionNotes];
  if (containerEngine === undefined) {
    ambiguities.push("no container engine found");
  }
  const orchestration = chooseOrchestration(found.candidates, label);
  return {
    repoPath,
    label,
    readiness: [],
    commandAllowlist: [],
    ...instructionFields,
    ...(hasClaudeDir ? { hooksFile: ".claude/settings.local.json" } : {}),
    ...(orchestration === undefined ? {} : { orchestration }),
    ...(containerEngine === undefined ? {} : { containerEngine }),
    candidates: found.candidates,
    ambiguities,
  };
}
