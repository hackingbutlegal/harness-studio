/**
 * The record a settings proposal leaves under `.work/settings-proposal/<component>/`. Its
 * sha256 is stored in the app store, so a record the app did not write (or that changed
 * after it did) is reported as unverified instead of prefilling the form.
 */
import { z } from "zod";

import { MODEL_ALIASES, RUN_OUTCOMES } from "@/lib/agent/types";
import type { ComponentName } from "@/lib/components/registry";

export const PROPOSAL_DIR = ".work/settings-proposal";

/** Directory of one component's proposal files, repo-relative. */
export function proposalDir(name: ComponentName): string {
  return `${PROPOSAL_DIR}/${name}`;
}

/** The record file, repo-relative. */
export function recordFile(name: ComponentName): string {
  return `${proposalDir(name)}/record.json`;
}

/** The key the record's hash is stored under in `<id>.results.json`. */
export function hashKey(name: ComponentName): string {
  return `settings-proposal/${name}`;
}

const pointerMap = z.record(z.string(), z.string());

const runSchema = z.object({
  model: z.enum(MODEL_ALIASES),
  models: z.array(z.string()),
  cost_usd: z.number().nullable(),
  turns: z.number().int().nonnegative().nullable(),
  outcome: z.enum(RUN_OUTCOMES),
  stream_path: z.string().nullable(),
});

export const proposalRecordSchema = z.object({
  component: z.string(),
  job_id: z.string(),
  captured_at: z.string(),
  target_revision: z.string().nullable(),
  /** Where the settings came from: the structured output, a JSON block in the reply text, or nothing. */
  origin: z.enum(["run", "text-fallback", "none"]),
  settings: z.unknown(),
  valid: z.boolean(),
  errors: pointerMap,
  warnings: pointerMap,
  sources: z.record(z.string(), z.literal("agent")),
  observed: z.array(z.string()),
  assumptions: z.array(z.string()),
  open_questions: z.array(z.string()),
  /** Why no settings came back, when `origin` is `none`. */
  note: z.string().nullable(),
  run: runSchema,
  code_graph: z.object({
    available: z.boolean(),
    reason: z.string().nullable(),
    chars: z.number().int().nonnegative(),
  }),
  prompt_chars: z.number().int().nonnegative(),
});

export type ProposalRecord = z.infer<typeof proposalRecordSchema>;

export function serializeRecord(record: ProposalRecord): string {
  return `${JSON.stringify(record, null, 2)}\n`;
}
