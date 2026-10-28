/**
 * What the target's GitNexus index says about itself: the record under `.gitnexus/`, whether
 * it matches the repo's HEAD, and the summary the dashboard shows.
 */
import { z } from "zod";

import type { HandlerDeps } from "@/lib/api/handlers";
import type { TargetConfig } from "@/lib/config/target-config";
import { targetRevision } from "@/lib/evidence/git";

export const GRAPH_DIR = ".gitnexus";

/** gitnexus 1.6 writes `gitnexus.json` and mirrors it to the older `meta.json`; either is read. */
export const META_FILES = [`${GRAPH_DIR}/gitnexus.json`, `${GRAPH_DIR}/meta.json`] as const;

const count = z.number().int().nonnegative().optional();

export const graphMetaSchema = z.object({
  repoPath: z.string(),
  lastCommit: z.string(),
  indexedAt: z.string(),
  stats: z
    .object({
      files: count,
      nodes: count,
      edges: count,
      communities: count,
      processes: count,
    })
    .optional(),
});

export type GraphMeta = z.infer<typeof graphMetaSchema>;

export type GraphStatus = "missing" | "stale" | "current";

export type StatusIo = Pick<HandlerDeps, "readRepoFile" | "assertNoSymlinkParts">;

export interface GraphMetaRead {
  meta: GraphMeta | null;
  /** The record file that was read, or null when none exists. */
  file: string | null;
  /** Why an existing record is unusable; null when it parsed or does not exist. */
  reason: string | null;
}

/** The index summary shown on the dashboard. */
export interface CodeGraphView {
  status: GraphStatus;
  indexedCommit: string | null;
  indexedAt: string | null;
  nodes: number | null;
  processes: number | null;
  /** The repo's HEAD, or `unknown` outside a git repo. */
  headCommit: string;
  /** Why the index record could not be used; null when it parsed or does not exist. */
  reason: string | null;
}

/** The first seven characters of a SHA; `unknown` stays as it is. */
export function shortSha(sha: string): string {
  return sha === "unknown" ? sha : sha.slice(0, 7);
}

/**
 * Reads the index record, trying `gitnexus.json` then `meta.json` under `.gitnexus/`.
 *
 * Returns:
 *   The parsed record, or `meta: null` with `reason` set when a record exists but is not
 *   valid JSON or not shaped like a gitnexus record; `reason` is null when no record exists.
 *
 * Throws:
 *   Error when a path passes through a symlink or resolves outside the repo.
 */
export async function readGraphMeta(io: StatusIo, cfg: TargetConfig): Promise<GraphMetaRead> {
  for (const file of META_FILES) {
    await io.assertNoSymlinkParts(cfg.repoPath, file);
    const text = await io.readRepoFile(cfg.repoPath, file);
    if (text === null) continue;
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return { meta: null, file, reason: `${file} is not valid JSON` };
    }
    const parsed = graphMetaSchema.safeParse(raw);
    if (!parsed.success) {
      const why = z.prettifyError(parsed.error);
      return { meta: null, file, reason: `${file} is not a gitnexus index record: ${why}` };
    }
    return { meta: parsed.data, file, reason: null };
  }
  return { meta: null, file: null, reason: null };
}

/** `missing` without a record, `current` when it names `head`, `stale` otherwise. */
export function graphStatus(meta: GraphMeta | null, head: string): GraphStatus {
  if (meta === null) return "missing";
  return meta.lastCommit === head ? "current" : "stale";
}

/** `readGraphMeta`, with a read that throws turned into an unusable record. */
async function readOrReason(io: StatusIo, cfg: TargetConfig): Promise<GraphMetaRead> {
  try {
    return await readGraphMeta(io, cfg);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { meta: null, file: null, reason };
  }
}

type MetaSummary = Pick<CodeGraphView, "indexedCommit" | "indexedAt" | "nodes" | "processes">;

function summarize(meta: GraphMeta | null): MetaSummary {
  if (meta === null) return { indexedCommit: null, indexedAt: null, nodes: null, processes: null };
  return {
    indexedCommit: meta.lastCommit,
    indexedAt: meta.indexedAt,
    nodes: meta.stats?.nodes ?? null,
    processes: meta.stats?.processes ?? null,
  };
}

/**
 * The dashboard summary: the record plus the repo's HEAD. Runs only `git rev-parse`.
 *
 * Returns:
 *   The view; when the record cannot be read at all (a symlinked `.gitnexus/`, say) the
 *   status is `missing` and `reason` says why.
 */
export async function codeGraphView(
  deps: StatusIo & Pick<HandlerDeps, "run">,
  cfg: TargetConfig,
): Promise<CodeGraphView> {
  const headCommit = await targetRevision(cfg.repoPath, deps.run);
  const read = await readOrReason(deps, cfg);
  return {
    status: graphStatus(read.meta, headCommit),
    ...summarize(read.meta),
    headCommit,
    reason: read.reason,
  };
}
