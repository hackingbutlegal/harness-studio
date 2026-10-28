import { z } from "zod";

import { MODEL_ALIASES, type ModelAlias } from "@/lib/agent/types";
import { modelRank, withinBand, type ModelBand } from "@/lib/agent/policy";

const CANONICAL_PREFIXES: Record<string, ModelAlias> = {
  "claude-haiku-": "haiku",
  "claude-sonnet-": "sonnet",
  "claude-opus-": "opus",
  "claude-fable-": "fable",
};

/**
 * Maps a canonical model id such as `claude-haiku-5-5` to its alias.
 *
 * Returns:
 *   The alias, or `undefined` for an id that is not a known Claude family.
 */
export function aliasOf(canonicalModelId: string): ModelAlias | undefined {
  for (const [prefix, alias] of Object.entries(CANONICAL_PREFIXES)) {
    if (canonicalModelId.startsWith(prefix)) return alias;
  }
  return undefined;
}

const runSummarySchema = z.looseObject({
  event: z.literal("RunSummary"),
  run_id: z.string(),
  task_type: z.string(),
  outcome: z.string(),
  model_requested: z.enum(MODEL_ALIASES),
  models: z.array(z.string()),
  cost_usd: z.number().nullable(),
});

export type LedgerRunSummary = z.infer<typeof runSummarySchema>;

/**
 * Parses ledger JSONL and returns its `RunSummary` lines. Blank lines, lines that are not
 * JSON, other events and malformed summaries are skipped.
 */
export function readRunSummaries(text: string): LedgerRunSummary[] {
  const summaries: LedgerRunSummary[] = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    const summary = runSummarySchema.safeParse(parsed);
    if (summary.success) summaries.push(summary.data);
  }
  return summaries;
}

export type Classification =
  | { kind: "within"; aliases: ModelAlias[]; top: ModelAlias }
  | { kind: "outside"; model: string; alias: ModelAlias }
  | { kind: "unknown"; model: string }
  | { kind: "empty" };

/**
 * Compares the models a ledger record names against a band.
 *
 * Returns:
 *   `within` with the aliases and the most capable one; `outside` naming the first model
 *   beyond the band; `unknown` naming the first id with no alias; `empty` when the record
 *   names no model.
 */
export function classifyModels(models: readonly string[], band: ModelBand): Classification {
  const aliases: ModelAlias[] = [];
  for (const model of models) {
    const alias = aliasOf(model);
    if (alias === undefined) return { kind: "unknown", model };
    if (!withinBand(alias, band)) return { kind: "outside", model, alias };
    aliases.push(alias);
  }
  const [first, ...rest] = aliases;
  if (first === undefined) return { kind: "empty" };
  const top = rest.reduce((a, b) => (modelRank(b) > modelRank(a) ? b : a), first);
  return { kind: "within", aliases, top };
}
