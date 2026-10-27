import { z } from "zod";

/** App-owned settings for External Integrations, stored under `components` in the config. */
export const externalIntegrationsConfigSchema = z.object({
  /** The question the local checkout cannot answer; the record starts with it. */
  question: z.string().min(1),
  /** `owner/repo` on GitHub; derived from `git remote get-url origin` when omitted. */
  slug: z
    .string()
    .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, "slug must be owner/repo")
    .optional(),
  /** Response fields the record must contain, besides `full_name`. */
  requiredFields: z.array(z.string().min(1)).optional(),
  /** Age after which a saved record is reported as stale, not current; 24 when omitted. */
  staleAfterHours: z.number().positive().optional(),
});

export type ExternalIntegrationsConfig = z.infer<typeof externalIntegrationsConfigSchema>;
