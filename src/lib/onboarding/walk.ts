import type { Dirent } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { hasGeneratedMarker } from "@/lib/generation/header";

export type CandidateKind =
  | "compose"
  | "dockerfile"
  | "dev-script"
  | "package-task"
  | "makefile-task"
  | "no-runtime";

/** A run-method candidate found in the target repo, before tracked status is known. */
export interface RawCandidate {
  kind: CandidateKind;
  path: string;
  what: string;
  ref: string;
}

/** Candidates plus problems found while reading candidate files. */
export interface Classified {
  candidates: RawCandidate[];
  problems: string[];
}

const MAX_DEPTH = 4;
const SKIPPED_DIRS = new Set([".git", "node_modules", ".work"]);
const COMPOSE_NAMES = new Set([
  "docker-compose.yml",
  "docker-compose.yaml",
  "compose.yml",
  "compose.yaml",
]);
const SCRIPT_DIRS = new Set(["dev", "scripts", "bin"]);
const SCRIPT_WORDS = ["dev", "start", "run", "up", "setup"];
const PACKAGE_SCRIPTS = ["dev", "start", "serve"];
const MAKE_TARGET = /^(dev|run|up|start|serve)\s*:(?!=)/;

async function readDirOrReport(
  root: string,
  relDir: string,
  problems: string[],
): Promise<Dirent[]> {
  try {
    return await readdir(join(root, relDir), { withFileTypes: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? String(error);
    problems.push(`could not read ${relDir === "" ? "." : relDir}: ${code}`);
    return [];
  }
}

/** A directory below the root that holds its own `.git` is another checkout, not this repo. */
function isNestedCheckout(entries: Dirent[], depth: number): boolean {
  return depth > 0 && entries.some((entry) => entry.name === ".git");
}

/**
 * Lists regular files under `root`, descending into directories up to depth 4.
 *
 * Root is depth 0, so `a/b/c/d/file` is found and `a/b/c/d/e/file` is not.
 * Symlinks are neither followed nor listed. A directory that cannot be read is
 * skipped and reported rather than aborting the walk. A directory with its own
 * `.git` entry (a git worktree such as Claude Code's `.claude/worktrees/*`, a
 * submodule or a vendored clone) is another checkout and is skipped whole.
 *
 * Args:
 *   root: Absolute repo directory.
 *
 * Returns:
 *   Repo-relative file paths with forward slashes, sorted, plus one
 *   `could not read <dir>: <code>` line per unreadable directory.
 */
export async function walkRepo(root: string): Promise<{ files: string[]; problems: string[] }> {
  const found: string[] = [];
  const problems: string[] = [];
  async function visit(relDir: string, depth: number): Promise<void> {
    const entries = await readDirOrReport(root, relDir, problems);
    if (isNestedCheckout(entries, depth)) return;
    for (const entry of entries) {
      const rel = relDir === "" ? entry.name : `${relDir}/${entry.name}`;
      if (entry.isFile()) {
        found.push(rel);
      } else if (entry.isDirectory() && depth < MAX_DEPTH && !SKIPPED_DIRS.has(entry.name)) {
        await visit(rel, depth + 1);
      }
    }
  }
  await visit("", 0);
  return { files: found.toSorted(), problems };
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function isDevScript(path: string): boolean {
  const parts = path.split("/");
  const [dir, name] = parts;
  if (parts.length !== 2 || dir === undefined || name === undefined) {
    return false;
  }
  const lower = name.toLowerCase();
  return (
    SCRIPT_DIRS.has(dir) && lower.endsWith(".sh") && SCRIPT_WORDS.some((w) => lower.includes(w))
  );
}

function classifyByName(path: string): RawCandidate | undefined {
  const name = baseName(path);
  if (COMPOSE_NAMES.has(name)) {
    return { kind: "compose", path, what: "compose file", ref: path };
  }
  if (name === "Dockerfile" || name.endsWith(".Dockerfile")) {
    return { kind: "dockerfile", path, what: "Dockerfile", ref: path };
  }
  if (isDevScript(path)) {
    return { kind: "dev-script", path, what: "dev script", ref: path };
  }
  return undefined;
}

async function isStudioFile(root: string, path: string): Promise<boolean> {
  return hasGeneratedMarker(await readFile(join(root, path), "utf8"));
}

/**
 * Reads the string-valued `scripts` of a package.json.
 *
 * Args:
 *   root: Absolute repo directory.
 *   path: Repo-relative path of the package.json.
 *
 * Returns:
 *   Script name to command; empty when the file has no `scripts` object.
 *
 * Throws:
 *   SyntaxError when the file is not valid JSON; the file system error when it cannot be read.
 */
export async function readPackageScripts(
  root: string,
  path: string,
): Promise<Record<string, string>> {
  const raw = await readFile(join(root, path), "utf8");
  const scripts = (JSON.parse(raw) as { scripts?: unknown }).scripts;
  const found: Record<string, string> = {};
  if (scripts === null || typeof scripts !== "object") {
    return found;
  }
  for (const [name, command] of Object.entries(scripts)) {
    if (typeof command === "string") {
      found[name] = command;
    }
  }
  return found;
}

async function packageTasks(root: string, path: string): Promise<RawCandidate[] | string> {
  let scripts: Record<string, string>;
  try {
    scripts = await readPackageScripts(root, path);
  } catch (error) {
    return `unreadable package.json: ${path} (${String(error)})`;
  }
  const tasks: RawCandidate[] = [];
  for (const name of PACKAGE_SCRIPTS) {
    const command = scripts[name];
    if (command !== undefined) {
      const what = `package.json script ${name}: ${command}`;
      tasks.push({ kind: "package-task", path, what, ref: `${path} (${name})` });
    }
  }
  return tasks;
}

async function makefileTasks(root: string): Promise<RawCandidate[]> {
  const raw = await readFile(join(root, "Makefile"), "utf8");
  const tasks: RawCandidate[] = [];
  for (const line of raw.split("\n")) {
    const target = MAKE_TARGET.exec(line)?.[1];
    if (target !== undefined) {
      const what = `Makefile target ${target}`;
      tasks.push({ kind: "makefile-task", path: "Makefile", what, ref: `Makefile (${target})` });
    }
  }
  return tasks;
}

/**
 * Classifies walked files into run-method candidates. A dev script whose first lines carry
 * the generated marker belongs to the studio and is skipped.
 *
 * Args:
 *   root: Absolute repo directory, used to read package.json and Makefile contents.
 *   files: Repo-relative paths from `walkRepo`.
 *
 * Returns:
 *   Candidates in path order (empty when nothing looks like a run method), and one
 *   problem line per package.json that is not valid JSON.
 */
export async function classifyFiles(root: string, files: string[]): Promise<Classified> {
  const candidates: RawCandidate[] = [];
  const problems: string[] = [];
  for (const path of files) {
    const byName = classifyByName(path);
    if (byName !== undefined) {
      if (byName.kind !== "dev-script" || !(await isStudioFile(root, path))) {
        candidates.push(byName);
      }
    } else if (baseName(path) === "package.json") {
      const tasks = await packageTasks(root, path);
      if (typeof tasks === "string") {
        problems.push(tasks);
      } else {
        candidates.push(...tasks);
      }
    } else if (path === "Makefile") {
      candidates.push(...(await makefileTasks(root)));
    }
  }
  return { candidates, problems };
}
