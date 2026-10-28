/**
 * Builds or refreshes the target's GitNexus index with the app's pinned `gitnexus analyze`,
 * then undoes everything the tool wrote outside `.gitnexus/`.
 *
 * `analyze` is run with `--index-only`, which keeps gitnexus 1.6 from editing `AGENTS.md`
 * and `CLAUDE.md` or installing skill files. Older and future versions are not trusted to
 * behave the same, so the three files it has been seen to touch (`AGENTS.md`, `CLAUDE.md`,
 * `.gitignore`) are snapshotted first and restored to their prior content, or removed when
 * they did not exist, whatever the run's outcome. `.gitnexus/` is then added to
 * `.git/info/exclude` with the app's own symlink checks.
 */
import { excludeGitEntry } from "@/lib/api/git-exclude";
import type { HandlerDeps } from "@/lib/api/handlers";
import type { TargetConfig } from "@/lib/config/target-config";
import { targetRevision, type RunResult } from "@/lib/evidence/git";
import type { JobFn } from "@/lib/jobs/job-runner";
import { gitnexusBin } from "@/lib/settings-proposal/code-graph/bin";
import {
  GRAPH_DIR,
  graphStatus,
  readGraphMeta,
  shortSha,
  type GraphMeta,
  type GraphMetaRead,
} from "@/lib/settings-proposal/code-graph/status";

/** Wall-clock bound on one `analyze` run. */
export const ANALYZE_TIMEOUT_MS = 10 * 60 * 1000;

/** The only `analyze` argv the app builds: index only, no file injection, never `--force`. */
export const ANALYZE_ARGV: readonly string[] = Object.freeze(["analyze", "--index-only"]);

/** Repo files gitnexus has been seen to edit or create; restored after every run. */
export const GUARDED_FILES: readonly string[] = Object.freeze([
  "AGENTS.md",
  "CLAUDE.md",
  ".gitignore",
]);

export const GRAPH_EXCLUDE_ENTRY = `${GRAPH_DIR}/`;

const TIMEOUT_CODE = 124;

export type GraphIo = Pick<
  HandlerDeps,
  "run" | "readRepoFile" | "writeRepoFile" | "removeRepoFile" | "assertNoSymlinkParts"
>;

export type Emit = (message: string) => void;

export type EnsureResult =
  | { ok: true; meta: GraphMeta; indexed: boolean }
  | { ok: false; reason: string };

/** Prior content per guarded file; null when the file did not exist. */
type Snapshot = Map<string, string | null>;

/** `N symbols, M flows` from the record's stats; a missing count reads `?`. */
export function countsOf(meta: GraphMeta): string {
  const nodes = meta.stats?.nodes ?? "?";
  const processes = meta.stats?.processes ?? "?";
  return `${nodes} symbols, ${processes} flows`;
}

function indexingMessage(before: GraphMetaRead, head: string): string {
  if (before.meta !== null) {
    const indexed = shortSha(before.meta.lastCommit);
    return `indexing the code graph (stale: indexed ${indexed}, HEAD ${shortSha(head)})`;
  }
  if (before.reason !== null) {
    return `indexing the code graph (the existing index record is unusable: ${before.reason})`;
  }
  return "indexing the code graph (first time)";
}

async function snapshotGuarded(io: GraphIo, cfg: TargetConfig): Promise<Snapshot> {
  const files: Snapshot = new Map();
  for (const rel of GUARDED_FILES) {
    await io.assertNoSymlinkParts(cfg.repoPath, rel);
    files.set(rel, await io.readRepoFile(cfg.repoPath, rel));
  }
  return files;
}

/** Puts every guarded file back as it was; a file that did not exist is removed. */
async function restoreGuarded(
  io: GraphIo,
  cfg: TargetConfig,
  prior: Snapshot,
  emit: Emit,
): Promise<void> {
  for (const [rel, content] of prior) {
    await io.assertNoSymlinkParts(cfg.repoPath, rel);
    const now = await io.readRepoFile(cfg.repoPath, rel);
    if (now === content) continue;
    if (content === null) {
      await io.removeRepoFile(cfg.repoPath, rel);
    } else {
      await io.writeRepoFile(cfg.repoPath, rel, content);
    }
    emit(`restored ${rel}`);
  }
}

function nonEmptyLines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

/** The timeout note for a killed run, else the first stderr line, else the last stdout line. */
function failureReason(result: RunResult): string {
  const stderr = nonEmptyLines(result.stderr);
  if (result.code === TIMEOUT_CODE) {
    const note = stderr.find((line) => line.startsWith("[runner] "));
    return `gitnexus analyze ${note?.slice("[runner] ".length) ?? "timed out"}`;
  }
  const detail = stderr[0] ?? nonEmptyLines(result.stdout).at(-1);
  return `gitnexus analyze exited ${result.code}${detail === undefined ? "" : `: ${detail}`}`;
}

/**
 * Makes sure the index matches HEAD, running `analyze` only when it is missing or stale.
 *
 * Args:
 *   io: Process runner and repo-confined file access.
 *   cfg: The target; `analyze` runs with `cwd: cfg.repoPath`.
 *   emit: Receives one line per phase for the job log.
 *
 * Returns:
 *   `{ ok: true, meta, indexed }` with the record now on disk (`indexed` false when it was
 *   already current), or `{ ok: false, reason }` naming the first error line. The guarded
 *   files are restored and `.gitnexus/` excluded in both cases.
 *
 * Throws:
 *   Error when a guarded file or the exclude file cannot be handled safely (a symlink), in
 *   which case the restore of the remaining files is not attempted.
 */
export async function ensureCodeGraph(
  io: GraphIo,
  cfg: TargetConfig,
  emit: Emit,
): Promise<EnsureResult> {
  const head = await targetRevision(cfg.repoPath, io.run);
  const before = await readGraphMeta(io, cfg);
  if (before.meta !== null && graphStatus(before.meta, head) === "current") {
    return { ok: true, meta: before.meta, indexed: false };
  }
  emit(indexingMessage(before, head));
  const prior = await snapshotGuarded(io, cfg);
  const started = Date.now();
  let result: RunResult;
  try {
    result = await io.run(process.execPath, [gitnexusBin(), ...ANALYZE_ARGV], {
      cwd: cfg.repoPath,
      timeoutMs: ANALYZE_TIMEOUT_MS,
    });
  } finally {
    await restoreGuarded(io, cfg, prior, emit);
  }
  for (const note of await excludeGitEntry(cfg.repoPath, GRAPH_EXCLUDE_ENTRY, io.run)) {
    emit(note);
  }
  if (result.code !== 0) {
    const reason = failureReason(result);
    emit(reason);
    return { ok: false, reason };
  }
  const after = await readGraphMeta(io, cfg);
  if (after.meta === null) {
    const why = after.reason === null ? "" : `: ${after.reason}`;
    const reason = `gitnexus analyze exited 0 but left no usable index record${why}`;
    emit(reason);
    return { ok: false, reason };
  }
  const seconds = Math.round((Date.now() - started) / 100) / 10;
  emit(`indexed: ${countsOf(after.meta)} in ${seconds}s`);
  return { ok: true, meta: after.meta, indexed: true };
}

/**
 * The dashboard's "Index code graph" job: `ensureCodeGraph` alone. A run that fails ends
 * the job in the `error` state with the reason.
 */
export function indexJob(deps: GraphIo, cfg: TargetConfig): JobFn {
  return async (emit) => {
    const result = await ensureCodeGraph(deps, cfg, emit);
    if (!result.ok) throw new Error(result.reason);
    if (!result.indexed) {
      const at = shortSha(result.meta.lastCommit);
      emit(`code graph is current at ${at}: ${countsOf(result.meta)}`);
    }
  };
}
