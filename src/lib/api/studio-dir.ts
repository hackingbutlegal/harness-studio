/** Filesystem checks for the studio folder; kept out of `config/studio.ts`, which the UI imports. */
import { lstat, stat } from "node:fs/promises";

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** What sits at `path` itself: a symlink is reported as such, never followed. */
async function kindOf(path: string): Promise<"dir" | "file" | "symlink" | "missing"> {
  try {
    const stats = await lstat(path);
    if (stats.isSymbolicLink()) return "symlink";
    return stats.isDirectory() ? "dir" : "file";
  } catch {
    return "missing";
  }
}

/**
 * Why the studio folder cannot be created for this repo, or undefined when it can: the repo
 * must be a directory and the studio path must be missing or already a real directory. A
 * symlink at the studio path (dangling or not) is refused, because every later write resolves
 * the studio folder's real path and would otherwise land wherever the link points.
 */
export async function studioDirProblem(
  repoPath: string,
  studioPath: string,
): Promise<string | undefined> {
  if (!(await isDirectory(repoPath))) {
    return `repoPath ${repoPath} does not exist or is not a directory`;
  }
  const kind = await kindOf(studioPath);
  if (kind === "file") {
    return `studioPath ${studioPath} exists and is not a directory; move it aside`;
  }
  if (kind === "symlink") {
    return `studioPath ${studioPath} is a symlink; remove the link so a real directory can be created`;
  }
  return undefined;
}
