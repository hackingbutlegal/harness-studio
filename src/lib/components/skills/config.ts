import { z } from "zod";

/** The Agent Skills spec: at most 64 lowercase letters, digits or hyphens, not at the ends. */
export const SKILL_NAME_PATTERN = /^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$/;

/** The spec's limit on `description`. */
export const MAX_DESCRIPTION_CHARS = 1024;

/** The default skill: the book's handoff bundle, which needs no external reporting tool. */
export const DEFAULT_SKILL_NAME = "handoff-bundle";

/** Spend ceiling for one `claude plugin eval` run when `maxCostUsd` is omitted. */
export const DEFAULT_MAX_COST_USD = 2;

/** App-owned settings for Skills, stored under `components` in the config. */
export const skillsConfigSchema = z
  .object({
    /** Skill directory and frontmatter name; `handoff-bundle` when omitted. */
    name: z
      .string()
      .regex(
        SKILL_NAME_PATTERN,
        "name must be 1-64 lowercase letters, digits or hyphens, not starting or ending with -",
      )
      .optional(),
    /** Frontmatter description; the generated default when omitted. */
    description: z.string().min(1).max(MAX_DESCRIPTION_CHARS).optional(),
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
  name: DEFAULT_SKILL_NAME,
  shouldTrigger:
    "I think the viewer role can delete other users' reports. Package what we have so a " +
    "reviewer can verify it without me.",
  shouldNotTrigger: "Explain what a docker compose profile is.",
  maxCostUsd: DEFAULT_MAX_COST_USD,
  runs: 1,
};
