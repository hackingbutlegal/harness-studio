import { z } from "zod";

const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/, "id must be a lowercase slug");

/** Enforcement tiers: what actually stops the action, and so what the check can prove. */
export const ENFORCEMENT_TIERS = ["hook", "isolation", "advisory"] as const;

export type EnforcementTier = (typeof ENFORCEMENT_TIERS)[number];

/** Rules the library ships; each has a text, a tier and, for `hook`, an enforcement. */
export const LIBRARY_RULE_IDS = [
  "no-ai-attribution-commit",
  "egress-allowlist",
  "no-settings-write",
  "in-scope-paths-only",
  "no-real-credentials",
  "no-identity-disclosure",
  "stop-and-report",
] as const;

export type LibraryRuleId = (typeof LIBRARY_RULE_IDS)[number];

const hostName = z
  .string()
  .regex(
    /^(\*\.)?[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*(:\d{1,5})?$/,
    "host must be a hostname or IP, optionally with *. prefix or :port",
  );

const regexText = z
  .string()
  .min(1)
  .superRefine((pattern, ctx) => {
    try {
      new RegExp(pattern);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      ctx.addIssue({ code: "custom", message: `not a valid regular expression: ${message}` });
    }
  });

const repoPath = z
  .string()
  .min(1)
  .refine(
    (path) => !path.startsWith("/") && !path.split("/").includes(".."),
    "path must be repo-relative: no leading / and no .. segment",
  );

/** The scope block pentester rules of engagement carry. */
const scopeSchema = z
  .object({
    /** Hosts the agent may send requests to; everything else is out of scope. */
    inScopeHosts: z.array(hostName),
    /** Repo-relative paths the agent may write under; `.` means the whole repo. */
    inScopePaths: z.array(repoPath).min(1),
    /** Systems, data or actions named as out of scope, in words. */
    outOfScope: z.array(z.string().min(1)),
    /** Conditions under which the agent must stop and report instead of continuing. */
    stopConditions: z.array(z.string().min(1)).min(1),
  })
  .strict();

const customRuleSchema = z
  .object({
    id: slug,
    text: z.string().min(1),
    /**
     * A custom rule can be hook-enforced only through `denyPattern`, a JavaScript regular
     * expression matched case-insensitively against the Bash command text; else it is advisory.
     */
    denyPattern: regexText.optional(),
    /** A command the pattern must match. The live check sends it to prove the rule denies. */
    denyExample: z.string().min(1).optional(),
  })
  .strict()
  .superRefine((rule, ctx) => {
    const { denyPattern, denyExample } = rule;
    if (denyPattern === undefined) {
      if (denyExample !== undefined) {
        ctx.addIssue({ code: "custom", path: ["denyExample"], message: "needs a denyPattern" });
      }
      return;
    }
    if (denyExample === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["denyExample"],
        message: "a rule with a denyPattern needs a denyExample command the pattern matches",
      });
      return;
    }
    try {
      if (!new RegExp(denyPattern, "i").test(denyExample)) {
        ctx.addIssue({
          code: "custom",
          path: ["denyExample"],
          message: "does not match the denyPattern; fix the example or the pattern",
        });
      }
    } catch {
      return;
    }
  });

/** App-owned settings for Security Boundaries, stored under `components` in the config. */
export const securityBoundariesConfigSchema = z
  .object({
    /** Library rules to include, by id. */
    library: z.array(z.enum(LIBRARY_RULE_IDS)).min(1),
    /** The user's own rules; one with `denyPattern` is enforced on Bash commands. */
    custom: z.array(customRuleSchema).optional(),
    scope: scopeSchema,
  })
  .strict();

export type SecurityBoundariesConfig = z.infer<typeof securityBoundariesConfigSchema>;
export type Scope = z.infer<typeof scopeSchema>;
export type CustomRule = z.infer<typeof customRuleSchema>;

/** A complete example entry, shown when the config is missing. */
export const EXAMPLE_CONFIG: SecurityBoundariesConfig = {
  library: [...LIBRARY_RULE_IDS],
  custom: [
    {
      id: "no-database-drops",
      text: "Never drop or truncate a table, even in the isolated instance.",
      denyPattern: "\\b(drop|truncate)\\s+table\\b",
      denyExample: 'psql -c "DROP TABLE users"',
    },
  ],
  scope: {
    inScopeHosts: ["127.0.0.1", "localhost", "api.github.com"],
    inScopePaths: ["."],
    outOfScope: ["any host not listed above", "production systems", "other users' data"],
    stopConditions: [
      "a credential or secret is found in the repo or a response",
      "an action would reach a host outside the allowlist",
      "the target's behavior differs from the preserved baseline in an unexplained way",
    ],
  },
};
