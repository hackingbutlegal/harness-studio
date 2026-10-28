import type { DetectedFacts } from "@/lib/config/target-config";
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
    const name = path.slice(path.lastIndexOf("/") + 1);
    const dot = name.lastIndexOf(".");
    const language = dot > 0 ? LANGUAGE_BY_EXTENSION[name.slice(dot + 1)] : undefined;
    if (language !== undefined) {
      counts.set(language, (counts.get(language) ?? 0) + 1);
    }
  }
  const ranked = [...counts].toSorted(compareRanked);
  return ranked.slice(0, MAX_LANGUAGES).map(([language]) => language);
}

/** The package manager implied by a root lock file: pnpm, then npm, then yarn. */
export function packageManagerOf(trackedPaths: Set<string>): DetectedFacts["packageManager"] {
  if (trackedPaths.has("pnpm-lock.yaml")) return "pnpm";
  if (trackedPaths.has("package-lock.json")) return "npm";
  return trackedPaths.has("yarn.lock") ? "yarn" : "none";
}

function runMethodOf(candidates: Candidate[]): DetectedFacts["runMethod"] {
  const composes = candidates.filter((c) => c.kind === "compose");
  if (composes.length === 1) return "compose";
  return candidates[0]?.kind ?? "no-runtime";
}

async function toolPresent(run: Runner, tool: string): Promise<boolean> {
  try {
    return (await run(tool, ["--version"])).code === 0;
  } catch {
    return false;
  }
}

async function originRemoteOf(run: Runner, repoPath: string): Promise<string | null> {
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
 * A missing or unparseable root package.json, a missing tool and a missing origin remote
 * each yield an empty value, never an error.
 *
 * Args:
 *   input: The repo path, tracked files, run-method candidates, the chosen instruction
 *     file, a process runner and a clock.
 *
 * Returns:
 *   The facts to store under `detected` in the target config.
 */
export async function detectFacts(input: {
  repoPath: string;
  tracked: Set<string>;
  candidates: Candidate[];
  instructionFile: { path: string; existed: boolean };
  run: Runner;
  now: () => Date;
}): Promise<DetectedFacts> {
  const { repoPath, tracked, candidates, instructionFile, run, now } = input;
  const [packageScripts, semgrep, just, originRemote] = await Promise.all([
    rootScripts(repoPath),
    toolPresent(run, "semgrep"),
    toolPresent(run, "just"),
    originRemoteOf(run, repoPath),
  ]);
  return {
    packageScripts,
    packageManager: packageManagerOf(tracked),
    languages: languagesOf(tracked),
    runMethod: runMethodOf(candidates),
    instructionFile,
    tools: { semgrep, just },
    originRemote,
    detectedAt: now().toISOString(),
  };
}
