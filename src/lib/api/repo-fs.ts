/**
 * File access inside a target repo, confined to that repo.
 *
 * Every path is repo-relative. A path that is absolute, escapes the repo with `..`, or
 * resolves outside it through a symlink is refused with an error naming the path, and a
 * write never goes through a symlink.
 */
import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

function isInside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function refusal(repoPath: string, rel: string, why: string): Error {
  return new Error(`Refusing repo path ${JSON.stringify(rel)} in ${repoPath}: ${why}`);
}

/** Resolves `rel` lexically under the repo's real path, refusing absolute paths and escapes. */
async function confined(repoPath: string, rel: string): Promise<{ root: string; path: string }> {
  if (isAbsolute(rel)) {
    throw refusal(repoPath, rel, "absolute paths are not allowed; use a repo-relative path");
  }
  const root = await realpath(repoPath);
  const path = resolve(root, rel);
  if (!isInside(root, path)) {
    throw refusal(repoPath, rel, "it escapes the repo");
  }
  return { root, path };
}

/** Returns the real path of `path`'s deepest existing ancestor (or itself). */
async function realAncestor(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if (!isMissing(error) || dirname(path) === path) throw error;
    return realAncestor(dirname(path));
  }
}

async function assertRealInside(root: string, path: string, rel: string): Promise<void> {
  const real = await realAncestor(path);
  if (real !== root && !isInside(root, real)) {
    throw refusal(root, rel, `it resolves outside the repo through a symlink (${real})`);
  }
}

async function isSymlink(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isSymbolicLink();
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}

/**
 * Reads a repo file.
 *
 * Args:
 *   repoPath: The target repo's root.
 *   rel: Repo-relative path.
 *
 * Returns:
 *   The UTF-8 content, or `null` when the file does not exist.
 *
 * Throws:
 *   Error naming `rel` when it is absolute, escapes the repo, or resolves outside it.
 */
export async function readRepoFile(repoPath: string, rel: string): Promise<string | null> {
  const { root, path } = await confined(repoPath, rel);
  await assertRealInside(root, path, rel);
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

/**
 * Writes a repo file atomically (temp file then rename), creating parent directories.
 *
 * Throws:
 *   Error naming `rel` when it is absolute, escapes the repo, has a parent directory that
 *   resolves outside the repo, or is itself a symlink.
 */
export async function writeRepoFile(repoPath: string, rel: string, content: string): Promise<void> {
  const { root, path } = await confined(repoPath, rel);
  const dir = dirname(path);
  await assertRealInside(root, dir, rel);
  await mkdir(dir, { recursive: true });
  await assertRealInside(root, dir, rel);
  if (await isSymlink(path)) {
    throw refusal(repoPath, rel, "it is a symlink; refusing to write through it");
  }
  const tmpPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmpPath, content, "utf8");
    await rename(tmpPath, path);
  } catch (error) {
    await rm(tmpPath, { force: true });
    throw error;
  }
}

/**
 * Removes a repo file; a missing file is not an error. A symlink is removed, not followed.
 *
 * Throws:
 *   Error naming `rel` when it is absolute, escapes the repo, or its parent directory
 *   resolves outside the repo.
 */
export async function removeRepoFile(repoPath: string, rel: string): Promise<void> {
  const { root, path } = await confined(repoPath, rel);
  await assertRealInside(root, dirname(path), rel);
  await rm(path, { force: true });
}
