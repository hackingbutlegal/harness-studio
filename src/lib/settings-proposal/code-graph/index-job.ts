/**
 * Builds or refreshes the target's GitNexus index with the app's pinned `gitnexus analyze`,
 * run inside the app-owned clone under the studio folder.
 *
 * `analyze` is run with `--index-only` and `cwd` set to the clone (`ensureClone`), so
 * whatever the tool writes (`.gitnexus/`, and in older versions `AGENTS.md`, `CLAUDE.md` and
 * `.gitignore` edits) lands in the clone, never in the target repo. The clone is checked out
 * at the repo's HEAD commit before every run, so the record's `lastCommit` matches HEAD.
 */
import type { HandlerDeps } from "@/lib/api/handlers";
import type { TargetConfig } from "@/lib/config/target-config";
import { targetRevision, type RunResult } from "@/lib/evidence/git";
import type { JobFn } from "@/lib/jobs/job-runner";
import { gitnexusBin } from "@/lib/settings-proposal/code-graph/bin";
import { cloneDir, ensureClone } from "@/lib/settings-proposal/code-graph/clone";
import {
  graphStatus,
  readGraphMeta,
  readGraphMetaOrReason,
  shortSha,
  type GraphMeta,
  type GraphMetaRead,
} from "@/lib/settings-proposal/code-graph/status";

/** Wall-clock bound on one `analyze` run. */
export const ANALYZE_TIMEOUT_MS = 10 * 60 * 1000;

/** The only `analyze` argv the app builds: index only, no file injection, never `--force`. */
export const ANALYZE_ARGV: readonly string[] = Object.freeze(["analyze", "--index-only"]);

const TIMEOUT_CODE = 124;

export type GraphIo = Pick<HandlerDeps, "run" | "readRepoFile" | "assertNoSymlinkParts">;

export type Emit = (message: string) => void;

export type EnsureResult =
  | { ok: true; meta: GraphMeta; indexed: boolean }
  | { ok: false; reason: string };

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

async function analyzeInClone(io: GraphIo, cfg: TargetConfig, emit: Emit): Promise<EnsureResult> {
  const started = Date.now();
  const result = await io.run(process.execPath, [gitnexusBin(), ...ANALYZE_ARGV], {
    cwd: cloneDir(cfg),
    timeoutMs: ANALYZE_TIMEOUT_MS,
  });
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
 * Makes sure the index matches the repo's HEAD, running `analyze` only when it is missing
 * or stale.
 *
 * Args:
 *   io: Process runner and studio-confined file access.
 *   cfg: The target; the clone and the index live under `cfg.studioPath`.
 *   emit: Receives one line per phase for the job log.
 *
 * Returns:
 *   `{ ok: true, meta, indexed }` with the record now on disk (`indexed` false when it was
 *   already current), or `{ ok: false, reason }` when the clone cannot be made or updated
 *   (a symlinked `.code-graph/`, a repo without commits, a failed git command) or `analyze`
 *   fails; the reason is also emitted. Nothing is spawned when the clone path is refused.
 */
export async function ensureCodeGraph(
  io: GraphIo,
  cfg: TargetConfig,
  emit: Emit,
): Promise<EnsureResult> {
  const head = await targetRevision(cfg.repoPath, io.run);
  const before = await readGraphMetaOrReason(io, cfg);
  if (before.meta !== null && graphStatus(before.meta, head) === "current") {
    return { ok: true, meta: before.meta, indexed: false };
  }
  emit(indexingMessage(before, head));
  const clone = await ensureClone(io, cfg, head, emit);
  if (!clone.ok) {
    emit(clone.reason);
    return clone;
  }
  return analyzeInClone(io, cfg, emit);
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
