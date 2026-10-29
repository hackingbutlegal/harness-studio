/**
 * Test support shared by the component test worlds: a repo and its sibling studio folder in
 * one temp directory, and a byte-level snapshot of a directory so a test can assert that a
 * check left the repo exactly as it found it.
 */
import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readdir, readFile, readlink, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { STUDIO_SUFFIX } from "@/lib/config/studio";

export type WorldDirs = { root: string; repo: string; studio: string };

/** Creates a fresh temp directory holding an empty `repo` and its empty sibling `repo_studio`. */
export async function newWorldDirs(prefix: string): Promise<WorldDirs> {
  const root = await realpath(await mkdtemp(join(tmpdir(), `${prefix}-`)));
  const repo = join(root, "repo");
  const studio = `${repo}${STUDIO_SUFFIX}`;
  await mkdir(repo);
  await mkdir(studio);
  return { root, repo, studio };
}

/**
 * Hashes every entry under `dir`, recursively, keyed by relative path. A symlink is hashed by
 * its target text and not followed, so the snapshot of a repo stays inside the repo.
 */
export async function snapshotDir(dir: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  await walk(dir, "", out);
  return out;
}

async function walk(dir: string, rel: string, out: Map<string, string>): Promise<void> {
  for (const name of (await readdir(join(dir, rel))).toSorted()) {
    const entryRel = rel === "" ? name : `${rel}/${name}`;
    const path = join(dir, entryRel);
    const stats = await lstat(path);
    if (stats.isSymbolicLink()) {
      out.set(entryRel, `link:${await readlink(path)}`);
    } else if (stats.isDirectory()) {
      out.set(entryRel, "dir");
      await walk(dir, entryRel, out);
    } else {
      out.set(
        entryRel,
        createHash("sha256")
          .update(await readFile(path))
          .digest("hex"),
      );
    }
  }
}
