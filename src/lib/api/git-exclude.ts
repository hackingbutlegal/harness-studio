/**
 * Adds `.work/` to a target repo's `.git/info/exclude`, so the studio's working files are
 * never committed by accident and no tracked file in the repo has to change.
 */
import type { Stats } from "node:fs";
import { lstat, readFile, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import type { Runner } from "@/lib/evidence/git";
import { writeFileAtomic } from "@/lib/fs/atomic";

export const NOT_A_GIT_REPO_NOTE = "not a git repository: add .work/ to your ignore rules by hand";

const WORK_ENTRIES = new Set([".work/", ".work", "/.work/"]);
const GIT_PATH_TIMEOUT_MS = 30_000;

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

function hasWorkEntry(content: string): boolean {
  return content.split("\n").some((line) => WORK_ENTRIES.has(line.trim()));
}

function withWorkEntry(content: string | null): string {
  if (content === null || content === "") return ".work/\n";
  const separator = content.endsWith("\n") ? "" : "\n";
  return `${content}${separator}.work/\n`;
}

/**
 * Ensures `.work/` is listed in the repo's git exclude file.
 *
 * Asks git where the exclude file is (`rev-parse --git-path info/exclude`, with fsmonitor
 * off so no repo-configured program runs), then appends a `.work/` line unless a line
 * already reads `.work/`, `.work` or `/.work/`. The file is replaced atomically and keeps
 * its permission bits.
 *
 * Args:
 *   repoPath: The target repo's root.
 *   run: Process runner used for the git query.
 *
 * Returns:
 *   Notes for the user: empty on success, or one line saying to add `.work/` by hand
 *   when the directory is not a git repository.
 *
 * Throws:
 *   Error naming the exclude path when `info/` or the file is a symlink or resolves
 *   outside the repo.
 */
export async function excludeWorkDir(repoPath: string, run: Runner): Promise<string[]> {
  const args = ["-C", repoPath, "-c", "core.fsmonitor=false", "rev-parse"];
  const result = await run("git", [...args, "--git-path", "info/exclude"], {
    cwd: repoPath,
    timeoutMs: GIT_PATH_TIMEOUT_MS,
  });
  const reported = result.stdout.trim();
  if (result.code !== 0 || reported === "") return [NOT_A_GIT_REPO_NOTE];
  const path = resolve(repoPath, reported);
  const existing = await checkExcludePath(repoPath, path);
  const content = await readOrNull(path);
  if (content !== null && hasWorkEntry(content)) return [];
  const options = existing === undefined ? {} : { mode: existing.mode & 0o7777 };
  await writeFileAtomic(path, withWorkEntry(content), options);
  return [];
}
