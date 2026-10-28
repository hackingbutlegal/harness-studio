/** Filesystem checks for the studio folder; kept out of `config/studio.ts`, which the UI imports. */
import { stat } from "node:fs/promises";

async function kindOf(path: string): Promise<"dir" | "file" | "missing"> {
  try {
    return (await stat(path)).isDirectory() ? "dir" : "file";
  } catch {
    return "missing";
  }
}

/**
 * Why the studio folder cannot be created for this repo, or undefined when it can: the repo
 * must be a directory and the studio path must be missing or already a directory.
 */
export async function studioDirProblem(
  repoPath: string,
  studioPath: string,
): Promise<string | undefined> {
  if ((await kindOf(repoPath)) !== "dir") {
    return `repoPath ${repoPath} does not exist or is not a directory`;
  }
  if ((await kindOf(studioPath)) === "file") {
    return `studioPath ${studioPath} exists and is not a directory; move it aside`;
  }
  return undefined;
}
