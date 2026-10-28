import type { ProposeSpec } from "@/lib/components/types";

/** What a Claude run needs to propose the telemetry ledger's settings from the repo. */
export const propose: ProposeSpec = {
  expert:
    "An engineer answers the six retention questions for this repository in concrete terms: " +
    "what a later reader of a run against this codebase needs, how much of each tool result " +
    "to keep, which revision marker starts a new reading, who reads the ledger and when it " +
    "is loaded. The events list stays at the six defaults unless the task needs fewer. " +
    "Redact patterns come from the token shapes this repo handles, read in .env.example, " +
    "the auth or API client code and the README's configuration section: one pattern per " +
    "credential format, never a copy of a real value, and none that matches an empty string.",
  readingPlan: [
    ".env.example",
    "the auth or API client modules",
    "README.md configuration section",
    ".github/workflows/*.yml for secrets in use",
  ],
  fieldGuide: [
    "retention.keep, detail, validFor, audience, entersContext, revised: the six answers, " +
      "one clause each, at most 120 characters; all six required.",
    "events: 1 to 8 Claude Code hook event names such as SessionStart, UserPromptSubmit, " +
      "PreToolUse, PostToolUse, Stop and SessionEnd; omit for those six defaults.",
    "redactPatterns: at most 4 JavaScript regular expressions, at most 60 characters each, " +
      "no flags, each matching a credential shape this repo uses (a prefix plus a fixed " +
      "length, for example) and never the empty string; omit when the rules that are always " +
      "on are enough.",
  ],
  capsSentence:
    "each retention answer at most 120 characters; at most 8 events; at most 4 " +
    "redactPatterns of 60 characters each.",
  caps: {
    "/retention/keep": { maxLength: 120 },
    "/retention/detail": { maxLength: 120 },
    "/retention/validFor": { maxLength: 120 },
    "/retention/audience": { maxLength: 120 },
    "/retention/entersContext": { maxLength: 120 },
    "/retention/revised": { maxLength: 120 },
    "/events": { maxItems: 8 },
    "/redactPatterns": { maxItems: 4 },
    "/redactPatterns/*": { maxLength: 60 },
  },
  codeGraphConcepts: ["credential or API token handling"],
  crossChecks: [],
};
