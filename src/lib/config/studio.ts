/**
 * The studio folder: the sibling directory `<repo-dir>_studio` that receives everything the
 * app writes for a target, or `<repo-dir>_studio_2`, `_3` and so on when the earlier ones
 * already exist. The target repo itself is only read.
 */
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";

export const USAGE_MODES = ["run-from-studio", "copy-into-repo"] as const;
export type UsageMode = (typeof USAGE_MODES)[number];

export const STUDIO_SUFFIX = "_studio";

/** `/code/app` gives `/code/app_studio`; ordinal 2 and up give `/code/app_studio_2`, `_3`... */
export function studioPathFor(repoPath: string, ordinal = 1): string {
  const tail = ordinal === 1 ? "" : `_${ordinal}`;
  return join(dirname(repoPath), `${basename(repoPath)}${STUDIO_SUFFIX}${tail}`);
}

/**
 * The ordinal a studio path carries for `repoPath`: 1 for the plain sibling, n for `_studio_n`
 * with n at least 2 and no leading zero; undefined for any other path.
 */
export function studioOrdinal(repoPath: string, studioPath: string): number | undefined {
  const plain = studioPathFor(repoPath);
  if (studioPath === plain) return 1;
  if (!studioPath.startsWith(`${plain}_`)) return undefined;
  const tail = studioPath.slice(plain.length + 1);
  if (!/^[1-9][0-9]*$/.test(tail)) return undefined;
  const ordinal = Number(tail);
  return ordinal >= 2 ? ordinal : undefined;
}

/**
 * Why a stored `studioPath` is not acceptable for `repoPath`, or undefined when it is: it must
 * be the sibling `<repo-dir>_studio` or a numbered `<repo-dir>_studio_n`, absolute, and never
 * inside the repo.
 */
export function studioPathProblem(repoPath: string, studioPath: string): string | undefined {
  if (!isAbsolute(studioPath)) return `studioPath ${studioPath} must be an absolute path`;
  const expected = studioPathFor(repoPath);
  if (studioOrdinal(repoPath, studioPath) === undefined) {
    return (
      `studioPath must be ${expected} or ${expected}_2, ${expected}_3 and so on ` +
      `(the repo directory's name plus ${STUDIO_SUFFIX}, numbered when the earlier ones exist)`
    );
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
