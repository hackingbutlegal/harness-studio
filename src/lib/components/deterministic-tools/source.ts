/**
 * Source state capture for the coverage check.
 *
 * Git runs only as `ls-files` (the tracked list from the index, and the untracked list from
 * a directory walk) and `rev-parse HEAD`, each with `core.fsmonitor` forced off. None of
 * them compares worktree content with the index, so no repo-configured clean or smudge
 * filter, textconv or external diff runs; they update no refs, so no hook runs; and they
 * use no network or pager. `git status` is not used: for a file whose stat data changed it
 * re-hashes the content through the repo's clean filter, a program from the repo's config.
 * Content changes are found by hashing each expected file here instead.
 */
import type { DeterministicToolsConfig } from "@/lib/components/deterministic-tools/config";
import type { EvalCtx } from "@/lib/components/types";
import { targetRevision } from "@/lib/evidence/git";
import { sha256 } from "@/lib/generation/apply";

const GIT_TIMEOUT_MS = 60_000;
const MAX_OUTPUT_CHARS = 500;
const MAX_LISTED = 10;

/**
 * The source as seen at one moment: HEAD, a hash of the untracked-file list, and a content
 * hash per expected file (tracked, under the scan roots, with a configured extension,
 * present on disk). Comparing two states detects a commit, an untracked file appearing or
 * going, and any edit to an expected file.
 */
export type SourceState = {
  head: string;
  /** SHA-256 of the untracked, not-ignored files under the scan roots, by name. */
  untrackedHash: string;
  /** Expected path to the SHA-256 of its content, in `git ls-files` order. */
  files: Map<string, string>;
  /**
   * Tracked files under the scan roots with a configured extension that are missing from
   * the working tree (deleted, or outside a sparse checkout); each one blocks coverage.
   */
  deleted: string[];
};

export type StateOutcome = { ok: true; state: SourceState } | { ok: false; problem: string };

function gitArgs(ctx: EvalCtx, args: string[]): string[] {
  return ["-C", ctx.cfg.repoPath, "-c", "core.fsmonitor=false", ...args];
}

async function git(ctx: EvalCtx, args: string[]): Promise<{ ok: boolean; out: string }> {
  const res = await ctx.run("git", gitArgs(ctx, args), {
    cwd: ctx.cfg.repoPath,
    timeoutMs: GIT_TIMEOUT_MS,
  });
  if (res.code === 0) return { ok: true, out: res.stdout };
  const detail = (res.stderr || res.stdout).trim().slice(0, MAX_OUTPUT_CHARS);
  const subcommand = args.find((arg) => !arg.startsWith("-")) ?? "";
  return { ok: false, out: `git ${subcommand} exited ${res.code}: ${detail}` };
}

/**
 * Lists tracked files under the scan roots with a configured extension, minus `exclude`.
 * Pathspecs are literal, so a root is never read as a glob or pathspec magic.
 */
async function trackedFiles(
  ctx: EvalCtx,
  settings: DeterministicToolsConfig,
  exclude: ReadonlySet<string>,
): Promise<{ ok: true; files: string[] } | { ok: false; problem: string }> {
  const args = ["--literal-pathspecs", "ls-files", "-z", "--", ...settings.paths];
  const res = await git(ctx, args);
  if (!res.ok) return { ok: false, problem: res.out };
  const unique = [...new Set(res.out.split("\0"))];
  const files = unique.filter(
    (path) =>
      path !== "" && !exclude.has(path) && settings.extensions.some((ext) => path.endsWith(ext)),
  );
  return { ok: true, files };
}

async function contentHash(ctx: EvalCtx, path: string): Promise<string | null> {
  try {
    const content = await ctx.readTarget(path);
    return content === null ? null : sha256(content);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return `unreadable: ${message}`;
  }
}

/**
 * Untracked, not-ignored files under the scan roots, one per entry, without entries under
 * `.work/`, where the check itself writes its evidence while it runs.
 */
async function untrackedFiles(
  ctx: EvalCtx,
  settings: DeterministicToolsConfig,
): Promise<{ ok: boolean; out: string }> {
  const args = ["--literal-pathspecs", "ls-files", "--others", "--exclude-standard", "-z"];
  const res = await git(ctx, [...args, "--", ...settings.paths]);
  if (!res.ok) return res;
  const kept = res.out.split("\0").filter((path) => path !== "" && !path.startsWith(".work/"));
  return { ok: true, out: kept.join("\0") };
}

/**
 * Captures the source state the scan runs against.
 *
 * Args:
 *   ctx: The evaluation context; git runs with fsmonitor off and a timeout.
 *   settings: The component config (scan roots and extensions).
 *   exclude: Repo paths that are never expected, such as the rule's own regression cases.
 *
 * Returns:
 *   The state, or a problem naming the git command that failed and its output.
 */
export async function captureSourceState(
  ctx: EvalCtx,
  settings: DeterministicToolsConfig,
  exclude: ReadonlySet<string>,
): Promise<StateOutcome> {
  const tracked = await trackedFiles(ctx, settings, exclude);
  if (!tracked.ok) return tracked;
  const untracked = await untrackedFiles(ctx, settings);
  if (!untracked.ok) return { ok: false, problem: untracked.out };
  const files = new Map<string, string>();
  const deleted: string[] = [];
  for (const path of tracked.files) {
    const hash = await contentHash(ctx, path);
    if (hash === null) deleted.push(path);
    else files.set(path, hash);
  }
  const head = await targetRevision(ctx.cfg.repoPath, ctx.run);
  return { ok: true, state: { head, untrackedHash: sha256(untracked.out), files, deleted } };
}

/** Joins up to ten paths and counts the rest, for one-line record entries. */
export function listed(paths: readonly string[]): string {
  const shown = paths.slice(0, MAX_LISTED).join(", ");
  const more = paths.length > MAX_LISTED ? ` and ${paths.length - MAX_LISTED} more` : "";
  return `${shown}${more}`;
}

function changedFiles(before: SourceState, after: SourceState): string[] {
  const changed: string[] = [];
  for (const [path, hash] of before.files) {
    if (after.files.get(path) !== hash) changed.push(path);
  }
  for (const path of after.files.keys()) {
    if (!before.files.has(path)) changed.push(path);
  }
  return changed;
}

/** Describes every difference between two states; empty means the source did not change. */
export function sourceChanges(before: SourceState, after: SourceState): string[] {
  const changes: string[] = [];
  if (before.head !== after.head) {
    changes.push(`HEAD moved from ${before.head} to ${after.head}`);
  }
  if (before.untrackedHash !== after.untrackedHash) {
    changes.push("untracked files under the scan roots changed");
  }
  const files = changedFiles(before, after);
  if (files.length > 0) {
    changes.push(`${files.length} expected files changed or appeared: ${listed(files)}`);
  }
  return changes;
}
