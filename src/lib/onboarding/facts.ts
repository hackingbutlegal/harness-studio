import type { DetectedFacts, TargetConfig } from "@/lib/config/target-config";
import type { Runner } from "@/lib/evidence/git";
import type { Candidate } from "@/lib/onboarding/detect";
import { readPackageScripts } from "@/lib/onboarding/walk";

const MAX_LANGUAGES = 5;

/** Maps a file extension (no dot) to the language name shown on the Build page. */
export const LANGUAGE_BY_EXTENSION: Readonly<Record<string, string>> = {
  ts: "TypeScript",
  tsx: "TypeScript",
  js: "JavaScript",
  mjs: "JavaScript",
  cjs: "JavaScript",
  py: "Python",
  cs: "C#",
  go: "Go",
  rs: "Rust",
  rb: "Ruby",
  java: "Java",
  php: "PHP",
  c: "C/C++",
  h: "C/C++",
  cpp: "C/C++",
  hpp: "C/C++",
};

function compareRanked([a, x]: [string, number], [b, y]: [string, number]): number {
  if (x !== y) return y - x;
  return a < b ? -1 : a > b ? 1 : 0;
}

function languageOf(path: string): string | undefined {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? LANGUAGE_BY_EXTENSION[name.slice(dot + 1)] : undefined;
}

/**
 * Names the languages of a repo from its tracked file extensions.
 *
 * Args:
 *   trackedPaths: Repo-relative paths of tracked files.
 *
 * Returns:
 *   Up to five language names, most files first, ties broken by name.
 */
export function languagesOf(trackedPaths: Iterable<string>): string[] {
  const counts = new Map<string, number>();
  for (const path of trackedPaths) {
    const language = languageOf(path);
    if (language !== undefined) {
      counts.set(language, (counts.get(language) ?? 0) + 1);
    }
  }
  const ranked = [...counts].toSorted(compareRanked);
  return ranked.slice(0, MAX_LANGUAGES).map(([language]) => language);
}

function countInDirectory(
  counts: Map<string, Map<string, number>>,
  language: string,
  path: string,
): void {
  const slash = path.indexOf("/");
  const dir = slash === -1 ? "." : path.slice(0, slash);
  const perDir = counts.get(language) ?? new Map<string, number>();
  perDir.set(dir, (perDir.get(dir) ?? 0) + 1);
  counts.set(language, perDir);
}

/**
 * Finds, for each language, the top-level directory holding most of its tracked files.
 *
 * Args:
 *   trackedPaths: Repo-relative paths of tracked files.
 *   languages: The language names to place.
 *
 * Returns:
 *   Language name to directory name, `"."` for files in the repo root; ties go to the
 *   lexically first directory. Languages with no tracked file are omitted.
 */
export function languageDirsOf(
  trackedPaths: Iterable<string>,
  languages: string[],
): Record<string, string> {
  const counts = new Map<string, Map<string, number>>();
  for (const path of trackedPaths) {
    const language = languageOf(path);
    if (language !== undefined && languages.includes(language)) {
      countInDirectory(counts, language, path);
    }
  }
  const result: Record<string, string> = {};
  for (const [language, perDir] of counts) {
    const best = [...perDir].toSorted(compareRanked)[0];
    if (best !== undefined) result[language] = best[0];
  }
  return result;
}

/**
 * The package manager implied by a root lock file: pnpm, then npm, then yarn.
 *
 * Args:
 *   rootEntries: Names of the entries in the repo root directory.
 */
export function packageManagerOf(rootEntries: Iterable<string>): DetectedFacts["packageManager"] {
  const names = new Set(rootEntries);
  if (names.has("pnpm-lock.yaml")) return "pnpm";
  if (names.has("package-lock.json")) return "npm";
  return names.has("yarn.lock") ? "yarn" : "none";
}

function runMethodOf(
  orchestration: TargetConfig["orchestration"] | undefined,
  candidates: Candidate[],
): DetectedFacts["runMethod"] {
  if (orchestration !== undefined) return orchestration.adapter;
  return candidates[0]?.kind ?? "no-runtime";
}

async function toolPresent(run: Runner, tool: string): Promise<boolean> {
  try {
    return (await run(tool, ["--version"])).code === 0;
  } catch {
    return false;
  }
}

/** Whether `semgrep` and `just` answer `--version`; a runner that throws counts as absent. */
export async function probeTools(run: Runner): Promise<DetectedFacts["tools"]> {
  const [semgrep, just] = await Promise.all([
    toolPresent(run, "semgrep"),
    toolPresent(run, "just"),
  ]);
  return { semgrep, just };
}

/** The `origin` remote URL, or null when there is none or git cannot be run. */
export async function probeRemote(repoPath: string, run: Runner): Promise<string | null> {
  try {
    const result = await run("git", ["-C", repoPath, "remote", "get-url", "origin"]);
    const url = result.stdout.trim();
    return result.code === 0 && url !== "" ? url : null;
  } catch {
    return null;
  }
}

async function rootScripts(repoPath: string): Promise<Record<string, string>> {
  try {
    return await readPackageScripts(repoPath, "package.json");
  } catch {
    return {};
  }
}

/**
 * Collects the repo facts that proposals and recommendations are built from.
 *
 * A missing or unparseable root package.json yields no scripts, never an error. The tool and
 * remote probes run in the caller (see `probeTools`, `probeRemote`) so they can overlap
 * other detection work.
 *
 * Args:
 *   input: The repo path, its root directory entries, tracked files (empty when git could
 *     not list them), run-method candidates, the chosen orchestration (undefined when the
 *     user must choose), the instruction file, probed tools and remote, and a clock.
 *
 * Returns:
 *   The facts to store under `detected` in the target config. `runMethod` is the chosen
 *   orchestration's adapter, else the first candidate's kind, else `no-runtime`.
 */
export async function detectFacts(input: {
  repoPath: string;
  rootEntries: string[];
  tracked: Set<string>;
  candidates: Candidate[];
  orchestration: TargetConfig["orchestration"] | undefined;
  instructionFile: { path: string; existed: boolean };
  tools: DetectedFacts["tools"];
  originRemote: string | null;
  now: () => Date;
}): Promise<DetectedFacts> {
  const { repoPath, rootEntries, tracked, candidates, orchestration, now } = input;
  const languages = languagesOf(tracked);
  return {
    packageScripts: await rootScripts(repoPath),
    packageManager: packageManagerOf(rootEntries),
    languages,
    languageDirs: languageDirsOf(tracked, languages),
    runMethod: runMethodOf(orchestration, candidates),
    instructionFile: input.instructionFile,
    tools: input.tools,
    originRemote: input.originRemote,
    detectedAt: now().toISOString(),
  };
}
