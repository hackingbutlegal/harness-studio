/**
 * The app-owned clone the code graph is built from.
 *
 * `gitnexus analyze` can only write its index into the directory it indexes, and the target
 * repo is read only, so the index is built in `<studio>/.code-graph/src`: a `git clone
 * --shared` of the repo, which borrows the repo's objects through
 * `.git/objects/info/alternates` instead of copying them, checked out detached at the
 * repo's HEAD commit. Nothing in the repo changes.
 */
import { join } from "node:path";

import type { HandlerDeps } from "@/lib/api/handlers";
import type { TargetConfig } from "@/lib/config/target-config";
import type { RunResult } from "@/lib/evidence/git";

/** Where the clone lives, relative to the studio folder. */
export const CLONE_REL = ".code-graph/src";

/** Wall-clock bound on each git command that makes or updates the clone. */
export const CLONE_GIT_TIMEOUT_MS = 120_000;

const TIMEOUT_CODE = 124;

export type CloneIo = Pick<HandlerDeps, "run" | "readRepoFile" | "assertNoSymlinkParts">;

export type CloneResult = { ok: true } | { ok: false; reason: string };

/** The clone's absolute path: `<studioPath>/.code-graph/src`. */
export function cloneDir(cfg: Pick<TargetConfig, "studioPath">): string {
  return join(cfg.studioPath, ".code-graph", "src");
}

/** The timeout note for a killed command, else the first stderr line. */
function failure(what: string, result: RunResult): CloneResult {
  const lines = result.stderr
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  if (result.code === TIMEOUT_CODE) {
    const note = lines.find((line) => line.startsWith("[runner] "));
    return { ok: false, reason: `${what} ${note?.slice("[runner] ".length) ?? "timed out"}` };
  }
  const detail = lines[0] === undefined ? "" : `: ${lines[0]}`;
  return { ok: false, reason: `${what} exited ${result.code}${detail}` };
}

function git(io: CloneIo, args: string[]): Promise<RunResult> {
  return io.run("git", ["-c", "core.fsmonitor=false", ...args], {
    timeoutMs: CLONE_GIT_TIMEOUT_MS,
  });
}

/** Why the clone path cannot be used (a symlink on the way, a missing studio folder), or null. */
async function pathProblem(io: CloneIo, cfg: TargetConfig): Promise<string | null> {
  try {
    await io.assertNoSymlinkParts(cfg.studioPath, CLONE_REL);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * Makes sure `<studio>/.code-graph/src` is a shared clone of the repo checked out at `head`.
 *
 * A missing clone is made with `git clone -q --shared --no-checkout <repo> <clone>`; an
 * existing one gets `git fetch -q origin`. Either way `git checkout -q --detach <head>`
 * follows, so the working tree matches the repo's HEAD commit (not a branch, and not the
 * repo's uncommitted changes).
 *
 * Args:
 *   io: Process runner and studio-confined file access.
 *   cfg: The target; the clone goes under `cfg.studioPath`.
 *   head: The repo's HEAD sha from `targetRevision`; `unknown` is refused.
 *   emit: Receives one line saying whether the clone is being made or updated.
 *
 * Returns:
 *   `{ ok: true }`, or `{ ok: false, reason }` when the repo has no HEAD commit, when
 *   `.code-graph/src` or any part of it is a symlink or the studio folder is missing (nothing
 *   is spawned in these cases), or when a git command fails or times out.
 */
export async function ensureClone(
  io: CloneIo,
  cfg: TargetConfig,
  head: string,
  emit: (message: string) => void,
): Promise<CloneResult> {
  if (head === "unknown") {
    return {
      ok: false,
      reason:
        `${cfg.repoPath} has no HEAD commit (not a git repository, or no commits yet); ` +
        "the code graph follows commits",
    };
  }
  const problem = await pathProblem(io, cfg);
  if (problem !== null) return { ok: false, reason: problem };
  const dir = cloneDir(cfg);
  const present = (await io.readRepoFile(cfg.studioPath, `${CLONE_REL}/.git/HEAD`)) !== null;
  if (present) {
    emit(`updating the clone to ${head.slice(0, 7)}`);
    const fetched = await git(io, ["-C", dir, "fetch", "-q", "origin"]);
    if (fetched.code !== 0) return failure("git fetch", fetched);
  } else {
    emit(`cloning the repo into ${dir} (shared objects, no copy)`);
    const cloned = await git(io, ["clone", "-q", "--shared", "--no-checkout", cfg.repoPath, dir]);
    if (cloned.code !== 0) return failure("git clone", cloned);
  }
  const checkedOut = await git(io, ["-C", dir, "checkout", "-q", "--detach", head]);
  if (checkedOut.code !== 0) return failure("git checkout", checkedOut);
  return { ok: true };
}
