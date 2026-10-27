import type { Stats } from "node:fs";
import { readFile, stat } from "node:fs/promises";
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

const INSTRUCTION_FILES = [".claude/CLAUDE.md", "CLAUDE.md", "AGENTS.md", ".cursorrules"];
const IMPORT_TOKEN = /(?:^|\s)@(\S+)/g;
const PLURAL: Record<Exclude<CandidateKind, "compose" | "no-runtime">, string> = {
  dockerfile: "Dockerfiles",
  "dev-script": "dev scripts",
  "package-task": "package.json tasks",
  "makefile-task": "Makefile targets",
};

const MISSING_CODES = new Set(["ENOENT", "ENOTDIR"]);

async function statOrMissing(path: string): Promise<Stats | undefined> {
  try {
    return await stat(path);
  } catch (error) {
    if (MISSING_CODES.has((error as NodeJS.ErrnoException).code ?? "")) {
      return undefined;
    }
    throw new Error(`cannot stat ${path}: ${String(error)}`, { cause: error });
  }
}

async function isFile(path: string): Promise<boolean> {
  return (await statOrMissing(path))?.isFile() ?? false;
}

async function isDirectory(path: string): Promise<boolean> {
  return (await statOrMissing(path))?.isDirectory() ?? false;
}

async function trackedFiles(repo: string, run: Runner): Promise<Set<string> | undefined> {
  const result = await run("git", ["-C", repo, "ls-files", "-z"]);
  if (result.code !== 0) {
    return undefined;
  }
  return new Set(result.stdout.split("\0").filter((path) => path !== ""));
}

function toCandidate(raw: RawCandidate, tracked: boolean): Candidate {
  if (raw.kind === "compose" && !tracked) {
    return {
      ...pick(raw),
      tracked,
      note: "untracked compose file; self-host or local-only stack?",
    };
  }
  return { ...pick(raw), tracked, note: `${tracked ? "tracked" : "untracked"} ${raw.what}` };
}

function pick(raw: RawCandidate): Pick<Candidate, "kind" | "path"> {
  return { kind: raw.kind, path: raw.path };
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

function chooseOrchestration(raws: RawCandidate[], project: string): Orchestration | undefined {
  if (raws.length === 0) {
    return { adapter: "no-runtime", handle: {} };
  }
  const compose = raws.filter((c) => c.kind === "compose");
  const only = compose.length === 1 ? compose[0] : undefined;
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
  repo: string,
  fromDir: string,
  target: string,
): Promise<string | undefined> {
  const full = resolve(fromDir, target);
  const rel = relative(repo, full);
  const inside = rel !== "" && !rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel);
  if (!inside || !(await isFile(full))) {
    return undefined;
  }
  return rel.split(sep).join("/");
}

async function instructionImports(
  repo: string,
  file: string,
): Promise<{ imports: string[]; unresolved: string[] }> {
  const text = await readFile(join(repo, file), "utf8");
  const fromDir = dirname(join(repo, file));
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

async function findInstructionFile(repo: string): Promise<string | undefined> {
  for (const candidate of INSTRUCTION_FILES) {
    if (await isFile(join(repo, candidate))) {
      return candidate;
    }
  }
  return undefined;
}

async function detectInstructions(
  repo: string,
): Promise<Partial<DraftConfig> & { notes: string[] }> {
  const file = await findInstructionFile(repo);
  if (file === undefined) {
    const tried = INSTRUCTION_FILES.join(", ");
    return { notes: [`no agent instruction file found (looked for ${tried})`] };
  }
  const { imports, unresolved } = await instructionImports(repo, file);
  return { agentInstructionFile: file, instructionImports: imports, notes: unresolved };
}

async function detectCandidates(
  repo: string,
  run: Runner,
): Promise<{ raws: RawCandidate[]; candidates: Candidate[]; notes: string[] }> {
  const [{ candidates: raws, problems }, tracked] = await Promise.all([
    walkRepo(repo).then((files) => classifyFiles(repo, files)),
    trackedFiles(repo, run),
  ]);
  const notes = [...problems, ...runMethodAmbiguities(raws)];
  if (tracked === undefined) {
    notes.push("not a git repository: tracked status unknown");
  }
  const candidates = raws.map((raw) => toCandidate(raw, tracked?.has(raw.path) ?? false));
  if (candidates.length === 0) {
    const note = "no run method detected; evaluation runs without a stack";
    candidates.push({ kind: "no-runtime", path: "", tracked: false, note });
  }
  return { raws, candidates, notes };
}

/**
 * Inspects a target repo and proposes a draft configuration for the user to confirm.
 *
 * Detection never silently picks between competing run methods: more than one
 * candidate of a kind, or a run method with no adapter, becomes an ambiguity line
 * and leaves `orchestration` undefined.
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
  const repo = resolve(repoPath);
  if (!(await isDirectory(repo))) {
    throw new Error(`repoPath ${repoPath} does not exist or is not a directory`);
  }
  const label = basename(repo);
  const [found, instructions, containerEngine, hasClaudeDir] = await Promise.all([
    detectCandidates(repo, run),
    detectInstructions(repo),
    detectEngine(run),
    isDirectory(join(repo, ".claude")),
  ]);
  const { notes: instructionNotes, ...instructionFields } = instructions;
  const ambiguities = [...found.notes, ...instructionNotes];
  if (containerEngine === undefined) {
    ambiguities.push("no container engine found");
  }
  const orchestration = chooseOrchestration(found.raws, label);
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
