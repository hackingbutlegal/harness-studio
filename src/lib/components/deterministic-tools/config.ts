import { z } from "zod";

const ruleId = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,63}$/, "id must be lowercase letters, digits or -");

/** App-owned settings for Deterministic Tools, stored under `components` in the config. */
export const deterministicToolsConfigSchema = z.object({
  /** The concrete question the scan answers, for example an inventory of one API. */
  question: z.string().min(1),
  rule: z.object({
    id: ruleId,
    languages: z.array(z.string().min(1)).min(1),
    /** Semgrep patterns, combined as `pattern-either`. */
    patterns: z.array(z.string().min(1)).min(1),
    message: z.string().min(1),
  }),
  /** Repo-relative scan roots, for example `["src"]`. */
  paths: z.array(z.string().min(1)).min(1),
  /** Extensions every expected file has, for example `[".cs"]`; drives the coverage check. */
  extensions: z.array(z.string().regex(/^\.[A-Za-z0-9]+$/, "extension like .cs")).min(1),
  /** Code the rule must match, kept as a regression case. */
  shouldMatch: z.string().min(1),
  /** Code the rule must not match. */
  shouldNotMatch: z.string().min(1),
});

export type DeterministicToolsConfig = z.infer<typeof deterministicToolsConfigSchema>;
