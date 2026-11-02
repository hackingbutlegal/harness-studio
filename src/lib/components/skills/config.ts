import { z } from "zod";

/** The Agent Skills spec: at most 64 lowercase letters, digits or hyphens, not at the ends. */
export const SKILL_NAME_PATTERN = /^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$/;

/** The spec's limit on `description`. */
export const MAX_DESCRIPTION_CHARS = 1024;

/**
 * Claude Code cuts a skill's listing entry (description plus `when_to_use`) at this many
 * characters (`skillListingMaxDescChars`, documented for 2.1.x), so the description the
 * model reads to decide on loading must fit under it.
 */
export const LISTING_ENTRY_CHARS = 1536;

/** The one skill this component generates: the book's handoff bundle, which needs no tool. */
export const SKILL_NAME = "handoff-bundle";

/** Spend ceiling for one `claude plugin eval` run when `maxCostUsd` is omitted. */
export const DEFAULT_MAX_COST_USD = 2;

/**
 * App-owned settings for Skills, stored under `components` in the config. The skill's name,
 * description and body are fixed, because the body is the handoff procedure and a description
 * that promised another method would be the trigger-versus-body mismatch the check exists to
 * catch; what varies per repo is the two requests the live check runs.
 */
export const skillsConfigSchema = z
  .object({
    /** A request the skill must trigger on, used as the should-trigger eval case. */
    shouldTrigger: z.string().min(1),
    /** An unrelated request the skill must not trigger on. */
    shouldNotTrigger: z.string().min(1),
    /** Hard spend ceiling for the eval run; 2 when omitted. */
    maxCostUsd: z.number().positive().optional(),
    /** Agent runs per case; 1 when omitted. */
    runs: z.number().int().min(1).max(5).optional(),
  })
  .strict();

export type SkillsConfig = z.infer<typeof skillsConfigSchema>;

/** A complete example entry, shown when the config is missing. */
export const EXAMPLE_CONFIG: SkillsConfig = {
  shouldTrigger:
    "I think the viewer role can delete other users' reports. Package what we have so a " +
    "reviewer can verify it without me.",
  shouldNotTrigger: "Explain what a docker compose profile is.",
  maxCostUsd: DEFAULT_MAX_COST_USD,
  runs: 1,
};
