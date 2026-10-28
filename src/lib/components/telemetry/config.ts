import { z } from "zod";

import { HOOK_EVENTS } from "@/lib/generation/hooks-file";

const regexText = z
  .string()
  .min(1)
  .superRefine((pattern, ctx) => {
    let compiled: RegExp;
    try {
      compiled = new RegExp(pattern, "g");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      ctx.addIssue({ code: "custom", message: `not a valid regular expression: ${message}` });
      return;
    }
    if (compiled.test("")) {
      ctx.addIssue({
        code: "custom",
        message: "matches the empty string, which would mask every position; make it stricter",
      });
    }
  });

/** Events the observe hooks record when `events` is omitted. */
export const DEFAULT_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "Stop",
  "SessionEnd",
] as const;

/**
 * The book's six retention questions, answered once per target. They are written to the
 * ledger schema file so a later reader knows what the ledger holds and why.
 */
const retentionSchema = z
  .object({
    /** What is worth preserving. */
    keep: z.string().min(1),
    /** At what level of detail. */
    detail: z.string().min(1),
    /** How long it remains valid. */
    validFor: z.string().min(1),
    /** Who needs to know about it. */
    audience: z.string().min(1),
    /** When it should enter the context window. */
    entersContext: z.string().min(1),
    /** When, if ever, it should be revised. */
    revised: z.string().min(1),
  })
  .strict();

/** App-owned settings for Telemetry, stored under `components` in the config. */
export const telemetryConfigSchema = z
  .object({
    retention: retentionSchema,
    /** Hook events written to the ledger; the default is the six workshop events. */
    events: z.array(z.enum(HOOK_EVENTS)).min(1).optional(),
    /**
     * JavaScript regular expressions (no flags, case-sensitive) whose matches are masked before a
     * line is written, in addition to the built-in rules.
     */
    redactPatterns: z.array(regexText).optional(),
  })
  .strict();

export type TelemetryConfig = z.infer<typeof telemetryConfigSchema>;
export type Retention = z.infer<typeof retentionSchema>;

/** A complete example entry, shown when the config is missing. */
export const EXAMPLE_CONFIG: TelemetryConfig = {
  retention: {
    keep: "every tool invocation, its outcome and duration, plus each run's model and cost",
    detail: "tool name and input, a bounded response excerpt, model, tokens and cost per run",
    validFor: "the life of the target revision; a new revision starts a new reading",
    audience: "the researcher improving the harness, never the agent during research",
    entersContext: "never automatically; only when a human asks a question the ledger answers",
    revised: "never; the ledger is append-only and is rotated, not edited",
  },
  events: [...DEFAULT_EVENTS],
  redactPatterns: ["AKIA[0-9A-Z]{16}", "ghp_[A-Za-z0-9]{36}"],
};
