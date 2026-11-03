import { z } from "zod";

/** `owner/repo` as GitHub spells it: letters, digits, `_`, `.` or `-` on each side. */
export const SLUG_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
/** A top-level response field, or a dotted path into nested objects (`owner.login`). */
export const FIELD_PATTERN = /^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+)*$/;

/** Fields required besides `full_name` when `requiredFields` is omitted. */
export const DEFAULT_REQUIRED_FIELDS = ["default_branch", "pushed_at"] as const;
/** Hours after which a fact record is stale, not current, when `staleAfterHours` is omitted. */
export const DEFAULT_STALE_AFTER_HOURS = 24;
/** How the fetch authenticates: not at all, or through the gh CLI's own login. */
export const AUTH_MODES = ["none", "gh"] as const;
export type Auth = (typeof AUTH_MODES)[number];
/** The auth mode when `auth` is omitted: one unauthenticated request. */
export const DEFAULT_AUTH: Auth = "none";

/**
 * Reports whether a slug names one GitHub repo: it matches `SLUG_PATTERN` and neither side
 * is `.` or `..`, which would make the API path point somewhere else.
 */
export function isSafeSlug(slug: string): boolean {
  if (!SLUG_PATTERN.test(slug)) return false;
  return slug.split("/").every((part) => part !== "." && part !== "..");
}

/** App-owned settings for External Integrations, stored under `components` in the config. */
export const externalIntegrationsConfigSchema = z
  .object({
    /** The question the local checkout cannot answer; the record starts with it. */
    question: z.string().min(1),
    /** `owner/repo` on GitHub; derived from `git remote get-url origin` when omitted. */
    slug: z
      .string()
      .refine(isSafeSlug, "slug must be owner/repo, and neither part may be . or ..")
      .optional(),
    /** Response fields the record must contain, besides `full_name`; dotted paths nest. */
    requiredFields: z
      .array(z.string().regex(FIELD_PATTERN, "field must be a name or a dotted path"))
      .optional(),
    /** Age after which a saved record is reported as stale, not current; 24 when omitted. */
    staleAfterHours: z.number().positive().optional(),
    /** `gh` sends the request through the gh CLI's login, for a private repo; `none` otherwise. */
    auth: z.enum(AUTH_MODES).optional(),
  })
  .strict();

export type ExternalIntegrationsConfig = z.infer<typeof externalIntegrationsConfigSchema>;
