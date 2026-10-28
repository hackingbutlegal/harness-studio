import { readdir } from "node:fs/promises";
import { join } from "node:path";

import { assertNoSymlinkParts } from "@/lib/api/repo-fs";

/**
 * Lists a repo directory's entry names, sorted, refusing a path through a symlink.
 *
 * Returns:
 *   The names, or null when the directory does not exist.
 *
 * Throws:
 *   Error naming `rel` when it escapes the repo or passes through a symlink, or when the
 *   path exists but cannot be listed.
 */
export async function listRepoDir(repoPath: string, rel: string): Promise<string[] | null> {
  await assertNoSymlinkParts(repoPath, rel);
  try {
    return (await readdir(join(repoPath, rel))).toSorted();
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    if (code === "ENOENT") return null;
    throw new Error(`Cannot list ${rel} in ${repoPath}`, { cause: error });
  }
}
