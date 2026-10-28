/**
 * The studio folder: the sibling directory `<repo-dir>_studio` that receives everything the
 * app writes for a target. The target repo itself is only read.
 */
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";

export const USAGE_MODES = ["run-from-studio", "copy-into-repo"] as const;
export type UsageMode = (typeof USAGE_MODES)[number];

export const STUDIO_SUFFIX = "_studio";

/** `/code/app` gives `/code/app_studio`. */
export function studioPathFor(repoPath: string): string {
  return join(dirname(repoPath), `${basename(repoPath)}${STUDIO_SUFFIX}`);
}

/**
 * Why a stored `studioPath` is not acceptable for `repoPath`, or undefined when it is: it must
 * be the sibling `<repo-dir>_studio`, absolute, and never inside the repo.
 */
export function studioPathProblem(repoPath: string, studioPath: string): string | undefined {
  if (!isAbsolute(studioPath)) return `studioPath ${studioPath} must be an absolute path`;
  const expected = studioPathFor(repoPath);
  if (studioPath !== expected) {
    return `studioPath must be ${expected} (the repo directory's name plus ${STUDIO_SUFFIX})`;
  }
  const inside = relative(repoPath, studioPath);
  if (inside === "" || (!inside.startsWith(`..${sep}`) && inside !== ".." && !isAbsolute(inside))) {
    return `studioPath ${studioPath} must not be inside the repo ${repoPath}`;
  }
  return undefined;
}

/** How the user runs the harness that lives in the studio folder, in one sentence each. */
export const USAGE_SUMMARY: Record<UsageMode, string> = {
  "run-from-studio":
    "Start Claude Code in the studio folder with the repo added as a directory; the harness " +
    "loads from there and the repo stays untouched.",
  "copy-into-repo":
    "Copy the files you approve from the studio folder into the repo yourself; the app never " +
    "writes there, and checks prove the studio copy, not the one in the repo.",
};

/**
 * Where a harness check's agent run lives: the studio folder as the working directory, so
 * the generated CLAUDE.md, hooks and skills load from there; the repo added with `--add-dir`;
 * and the stream and ledger under `<studio>/.work`.
 */
export function harnessRunDirs(cfg: { repoPath: string; studioPath: string }): {
  cwd: string;
  addDirs: readonly string[];
  workDir: string;
} {
  return {
    cwd: cfg.studioPath,
    addDirs: [cfg.repoPath],
    workDir: join(cfg.studioPath, ".work"),
  };
}
