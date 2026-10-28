/**
 * Adds a directory entry (`.work/`, `.gitnexus/`) to a target repo's `.git/info/exclude`, so
 * the studio's working files are never committed by accident and no tracked file in the repo
 * has to change.
 */
import type { Stats } from "node:fs";
import { lstat, readFile, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import type { Runner } from "@/lib/evidence/git";
import { writeFileAtomic } from "@/lib/fs/atomic";

/** Note returned when the repo is not under git; names the entry to add by hand. */
export function notAGitRepoNote(entry: string): string {
  return `not a git repository: add ${entry} to your ignore rules by hand`;
}

export const NOT_A_GIT_REPO_NOTE = notAGitRepoNote(".work/");

const GIT_PATH_TIMEOUT_MS = 30_000;
const ENTRY_PATTERN = /^[A-Za-z0-9._-]+\/$/;

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function lstatOrMissing(path: string): Promise<Stats | undefined> {
  try {
    return await lstat(path);
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

async function readOrNull(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

function isWithin(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function refusal(path: string, why: string): Error {
  return new Error(`Refusing to update git exclude file ${path}: ${why}`);
}

async function refuseSymlinks(path: string): Promise<{ info?: Stats; file?: Stats }> {
  const infoDir = dirname(path);
  const info = await lstatOrMissing(infoDir);
  if (info?.isSymbolicLink() === true) throw refusal(path, `${infoDir} is a symlink`);
  const file = await lstatOrMissing(path);
  if (file?.isSymbolicLink() === true) throw refusal(path, "it is a symlink");
  return { ...(info === undefined ? {} : { info }), ...(file === undefined ? {} : { file }) };
}

/**
 * Checks the exclude file git reported before anything touches it.
 *
 * Neither `info/` nor the file may be a symlink. The real `info/` (or, when it does not
 * exist yet, its parent) must lie inside the repo's real path, except when the repo's
 * `.git` is a regular file: then it is a worktree or submodule pointer, and the path git
 * reported is authoritative even though it lies elsewhere.
 */
async function checkExcludePath(repoPath: string, path: string): Promise<Stats | undefined> {
  const infoDir = dirname(path);
  const { info, file } = await refuseSymlinks(path);
  const realRepo = await realpath(repoPath);
  const realInfo = await realpath(info === undefined ? dirname(infoDir) : infoDir);
  const dotGit = await lstatOrMissing(join(realRepo, ".git"));
  if (!isWithin(realRepo, realInfo) && dotGit?.isFile() !== true) {
    throw refusal(path, `it resolves outside the repo ${realRepo} (${realInfo})`);
  }
  return file;
}

/** The spellings of `entry` that already exclude the directory: `x/`, `x` and `/x/`. */
function spellingsOf(entry: string): Set<string> {
  const name = entry.slice(0, -1);
  return new Set([entry, name, `/${entry}`]);
}

function hasEntry(content: string, entry: string): boolean {
  const spellings = spellingsOf(entry);
  return content.split("\n").some((line) => spellings.has(line.trim()));
}

function withEntry(content: string | null, entry: string): string {
  if (content === null || content === "") return `${entry}\n`;
  const separator = content.endsWith("\n") ? "" : "\n";
  return `${content}${separator}${entry}\n`;
}

/**
 * Ensures a directory entry is listed in the repo's git exclude file.
 *
 * Asks git where the exclude file is (`rev-parse --git-path info/exclude`, with fsmonitor
 * off so no repo-configured program runs), then appends the entry unless a line already
 * reads `<name>/`, `<name>` or `/<name>/`. The file is replaced atomically and keeps its
 * permission bits.
 *
 * Args:
 *   repoPath: The target repo's root.
 *   entry: A top-level directory with a trailing slash, for example `.work/`.
 *   run: Process runner used for the git query.
 *
 * Returns:
 *   Notes for the user: empty on success, or one line saying to add the entry by hand
 *   when the directory is not a git repository.
 *
 * Throws:
 *   Error naming the entry when it is not `<name>/`; Error naming the exclude path when
 *   `info/` or the file is a symlink or resolves outside the repo.
 */
export async function excludeGitEntry(
  repoPath: string,
  entry: string,
  run: Runner,
): Promise<string[]> {
  if (!ENTRY_PATTERN.test(entry)) {
    throw new Error(
      `Invalid git exclude entry ${JSON.stringify(entry)}: expected a top-level directory ` +
        "name with a trailing slash, for example .work/",
    );
  }
  const args = ["-C", repoPath, "-c", "core.fsmonitor=false", "rev-parse"];
  const result = await run("git", [...args, "--git-path", "info/exclude"], {
    cwd: repoPath,
    timeoutMs: GIT_PATH_TIMEOUT_MS,
  });
  const reported = result.stdout.trim();
  if (result.code !== 0 || reported === "") return [notAGitRepoNote(entry)];
  const path = resolve(repoPath, reported);
  const existing = await checkExcludePath(repoPath, path);
  const content = await readOrNull(path);
  if (content !== null && hasEntry(content, entry)) return [];
  const options = existing === undefined ? {} : { mode: existing.mode & 0o7777 };
  await writeFileAtomic(path, withEntry(content, entry), options);
  return [];
}

/** Ensures `.work/` is listed in the repo's git exclude file; see `excludeGitEntry`. */
export function excludeWorkDir(repoPath: string, run: Runner): Promise<string[]> {
  return excludeGitEntry(repoPath, ".work/", run);
}
