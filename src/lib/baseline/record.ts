/**
 * The preserved baseline and its controlled comparison, as written under `.work/baseline/`.
 * Both files are hashed into the app store when written and trusted on read only when the
 * hash matches, because the target can plant or edit anything under `.work/`.
 */
import { z } from "zod";

import { MODEL_ALIASES, RUN_OUTCOMES } from "@/lib/agent/types";

/** Repo-relative directory holding every baseline file. */
export const BASELINE_DIR = ".work/baseline";

/** Repo-relative path of the baseline record. */
export const BASELINE_FILE = `${BASELINE_DIR}/baseline.json`;

/** App-store hash keys for the two record kinds. */
export const HASH_KEYS = { baseline: "baseline", comparison: "baseline-comparison" } as const;

/** The fields of the survey's structured answer, in the order they are rendered. */
export const SURVEY_FIELDS = [
  "what_it_is",
  "how_it_runs",
  "input_boundaries",
  "first_tests",
  "cannot_determine",
  "observed",
  "interpreted",
  "open_questions",
] as const;

export type SurveyField = (typeof SURVEY_FIELDS)[number];

const toolCallSchema = z.object({
  tool_use_id: z.string(),
  name: z.string(),
  input: z.unknown(),
});

export type RecordedToolCall = z.infer<typeof toolCallSchema>;

const inventorySchema = z.object({
  instruction_file: z.object({
    path: z.string(),
    present: z.boolean(),
    marker_blocks: z.array(z.string()),
  }),
  hooks_file: z.object({
    path: z.string(),
    present: z.boolean(),
    events: z.array(z.string()),
    problem: z.string().nullable(),
  }),
  readiness_script: z.boolean(),
  threads_index: z.boolean(),
  ledger_lines: z.number().int().nonnegative().nullable(),
  skills: z.array(z.string()),
  components_built: z.array(z.string()),
});

export type Inventory = z.infer<typeof inventorySchema>;

export const baselineRecordSchema = z.object({
  captured_at: z.string(),
  target_revision: z.string(),
  task: z.string(),
  model_requested: z.enum(MODEL_ALIASES),
  max_budget_usd: z.number().positive(),
  tools: z.array(z.string()),
  models: z.array(z.string()),
  cost_usd: z.number().nullable(),
  turns: z.number().nullable(),
  tool_calls: z.array(toolCallSchema),
  outcome: z.enum(RUN_OUTCOMES),
  complete: z.boolean(),
  inventory: inventorySchema,
  prompt: z.string(),
  structured_output: z.unknown(),
  result_text: z.string().nullable(),
  stream_path: z.string().nullable(),
});

export type BaselineRecord = z.infer<typeof baselineRecordSchema>;

const runSideSchema = z.object({
  outcome: z.enum(RUN_OUTCOMES),
  models: z.array(z.string()),
  cost_usd: z.number().nullable(),
  turns: z.number().nullable(),
  tool_calls: z.array(toolCallSchema),
});

export type RunSide = z.infer<typeof runSideSchema>;

const hookSeenSchema = z.object({
  hook_name: z.string(),
  event: z.string(),
  exit_code: z.number().nullable(),
  outcome: z.string().nullable(),
});

const fieldDiffSchema = z.object({
  field: z.enum(SURVEY_FIELDS),
  baseline_count: z.number().int().nonnegative(),
  harnessed_count: z.number().int().nonnegative(),
  same: z.boolean(),
});

export type FieldDiff = z.infer<typeof fieldDiffSchema>;

export const comparisonRecordSchema = z.object({
  compared_at: z.string(),
  target_revision: z.string(),
  baseline_captured_at: z.string(),
  baseline_revision: z.string(),
  model_requested: z.enum(MODEL_ALIASES),
  max_budget_usd: z.number().positive(),
  /** What the harnessed run loaded as settings, in words. */
  settings_used: z.string(),
  baseline_run: runSideSchema,
  harnessed_run: runSideSchema.extend({
    hooks: z.array(hookSeenSchema),
    stream_path: z.string().nullable(),
    structured_output: z.unknown(),
    result_text: z.string().nullable(),
  }),
  read_threads_index: z.boolean(),
  read_scripts: z.array(z.string()),
  field_diff: z.array(fieldDiffSchema),
});

export type ComparisonRecord = z.infer<typeof comparisonRecordSchema>;

/** Serializes a record the way it is written and hashed: two-space JSON, final newline. */
export function serializeRecord(record: BaselineRecord | ComparisonRecord): string {
  return `${JSON.stringify(record, null, 2)}\n`;
}

/** Repo-relative path of the comparison captured at `comparedAt` (an ISO timestamp). */
export function comparisonFile(comparedAt: string): string {
  return `${BASELINE_DIR}/comparison-${comparedAt.replaceAll(":", "-")}.json`;
}

/** Matches the file names `comparisonFile` produces. */
export const COMPARISON_NAME = /^comparison-[0-9T.Z-]+\.json$/;
