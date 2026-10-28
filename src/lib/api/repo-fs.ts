/**
 * File access inside a target repo, confined to that repo.
 *
 * Every path is repo-relative. A path that is absolute, escapes the repo with `..`, or
 * resolves outside it through a symlink is refused with an error naming the path, and a
 * write never goes through a symlink.
 */
import type { Stats } from "node:fs";
import { lstat, mkdir, readFile, realpath, rm } from "node:fs/promises";
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";

import { writeFileAtomic } from "@/lib/fs/atomic";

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

async function lstatOrMissing(path: string): Promise<Stats | undefined> {
  try {
    return await lstat(path);
  } catch (error) {
    if (isMissing(error)) return undefined;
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
 * An existing file keeps its permission bits.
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
  const existing = await lstatOrMissing(path);
  if (existing?.isSymbolicLink() === true) {
    throw refusal(repoPath, rel, "it is a symlink; refusing to write through it");
  }
  const options = existing === undefined ? {} : { mode: existing.mode & 0o7777 };
  await writeFileAtomic(path, content, options);
}

/**
 * Removes a regular repo file. A missing file is not an error.
 *
 * Throws:
 *   Error naming `rel` when it is absolute, escapes the repo, resolves outside it through a
 *   symlink, or is itself a symlink or a directory.
 */
export async function removeRepoFile(repoPath: string, rel: string): Promise<void> {
  const { root, path } = await confined(repoPath, rel);
  await assertRealInside(root, dirname(path), rel);
  const existing = await lstatOrMissing(path);
  if (existing === undefined) return;
  if (existing.isSymbolicLink()) {
    throw refusal(repoPath, rel, "it is a symlink; refusing to remove it");
  }
  if (!existing.isFile()) {
    throw refusal(repoPath, rel, "it is not a regular file");
  }
  await rm(path);
}

/**
 * Creates a directory inside the repo, refusing to pass through any symlink.
 *
 * Each component under the repo root is checked with `lstat` and created only if missing,
 * so nothing is ever created outside the repo. Use it before handing a directory to code
 * that writes into it without its own containment checks.
 *
 * Args:
 *   repoPath: The target repo's root.
 *   rel: Repo-relative directory path, for example `.work/results`.
 *
 * Returns:
 *   The directory's absolute path.
 *
 * Throws:
 *   Error naming `rel` when it is absolute, escapes the repo, or any component is a
 *   symlink or not a directory.
 */
export async function ensureRepoDir(repoPath: string, rel: string): Promise<string> {
  const { root, path } = await confined(repoPath, rel);
  let current = root;
  for (const part of relative(root, path).split(sep)) {
    current = join(current, part);
    const stats = await lstatOrMissing(current);
    if (stats === undefined) {
      await mkdir(current);
    } else if (stats.isSymbolicLink() || !stats.isDirectory()) {
      const what = stats.isSymbolicLink() ? "a symlink" : "not a directory";
      throw refusal(repoPath, rel, `${relative(root, current)} is ${what}`);
    }
  }
  const real = await realpath(path);
  if (!isInside(root, real)) {
    throw refusal(repoPath, rel, `it resolves outside the repo (${real})`);
  }
  return path;
}

/**
 * Maps a path relative to `.work/` onto its repo-relative form.
 *
 * Args:
 *   rel: A path under `.work/`, for example `context/errors.raw.txt`.
 *
 * Returns:
 *   The repo-relative path, for example `.work/context/errors.raw.txt`.
 *
 * Throws:
 *   Error naming `rel` when it is empty, absolute, or leaves `.work/` with `..`.
 */
export function workRelPath(rel: string): string {
  const normalized = posix.normalize(rel.replaceAll("\\", "/"));
  const escapes = normalized === ".." || normalized.startsWith("../");
  if (rel === "" || normalized === "." || isAbsolute(rel) || posix.isAbsolute(normalized)) {
    throw new Error(`Refusing .work path ${JSON.stringify(rel)}: expected a relative file path`);
  }
  if (escapes) {
    throw new Error(`Refusing .work path ${JSON.stringify(rel)}: it leaves .work/`);
  }
  return `.work/${normalized}`;
}

/**
 * Refuses a repo-relative path if any existing part of it, from the repo root down, is a
 * symlink. Missing parts are fine. Use it where a path must stay inside a directory, not
 * just inside the repo (for example `.work/`).
 *
 * Throws:
 *   Error naming `rel` when it is absolute, escapes the repo, or passes through a symlink.
 */
export async function assertNoSymlinkParts(repoPath: string, rel: string): Promise<void> {
  const { root, path } = await confined(repoPath, rel);
  let current = root;
  for (const part of relative(root, path).split(sep)) {
    current = join(current, part);
    const stats = await lstatOrMissing(current);
    if (stats === undefined) return;
    if (stats.isSymbolicLink()) {
      throw refusal(repoPath, rel, `${relative(root, current)} is a symlink`);
    }
  }
}
