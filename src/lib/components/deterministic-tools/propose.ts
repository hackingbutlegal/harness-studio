import type { ProposeSpec } from "@/lib/components/types";

/** What a Claude run needs to propose a Semgrep inventory rule from the repo. */
export const propose: ProposeSpec = {
  expert:
    "An engineer picks the language the repo is mostly written in, the directory that holds " +
    "it, and one API worth an inventory: where shell commands are run, where raw SQL is " +
    "built, where a request body is parsed. The patterns are Semgrep syntax for that " +
    "language (metavariables like $X, ... for any arguments), each confirmed against at " +
    "least one real call site read in a file. paths are the top directories to scan, as " +
    "tsconfig or pyproject include them; extensions are what every expected file ends with. " +
    "shouldMatch is a short snippet in the repo's own style that the rule must flag and " +
    "shouldNotMatch one it must leave alone; both are code, not prose.",
  readingPlan: [
    "the directory detection found most code in",
    "tsconfig.json or pyproject.toml include",
    "grep for the starting point's patterns",
    "one call site per pattern",
  ],
  fieldGuide: [
    "question: the one inventory question the scan answers, at most 120 characters; a match " +
      "is an item, never a finding.",
    "rule.id: lowercase slug of letters, digits or -, at most 40 characters; it names the " +
      "rule file and scripts/scan-<id>.sh.",
    "rule.languages: 1 or 2 Semgrep language names (typescript, python, go, csharp and so " +
      "on), each at most 10 characters.",
    "rule.patterns: 1 to 5 Semgrep patterns combined with pattern-either, each at most 60 " +
      "characters.",
    "rule.message: what a match means, at most 100 characters.",
    "paths: 1 to 3 scan roots relative to the repo, at most 40 characters each, normalized: " +
      "no leading / or -, no .., no trailing /; . means the whole repo.",
    "extensions: 1 to 4 extensions every expected file has, written like .ts, at most 8 " +
      "characters each.",
    "shouldMatch: code the rule must match, at most 240 characters; shouldNotMatch: code it " +
      "must not match, at most 160; newlines are allowed in both.",
  ],
  capsSentence:
    "question at most 120 characters; id at most 40; at most 2 languages of 10 characters; " +
    "at most 5 patterns of 60; message at most 100; at most 3 paths of 40; at most 4 " +
    "extensions of 8; shouldMatch at most 240 and shouldNotMatch at most 160.",
  caps: {
    "/question": { maxLength: 120 },
    "/rule/id": { maxLength: 40 },
    "/rule/languages": { maxItems: 2 },
    "/rule/languages/*": { maxLength: 10 },
    "/rule/patterns": { maxItems: 5 },
    "/rule/patterns/*": { maxLength: 60 },
    "/rule/message": { maxLength: 100 },
    "/paths": { maxItems: 3 },
    "/paths/*": { maxLength: 40 },
    "/extensions": { maxItems: 4 },
    "/extensions/*": { maxLength: 8 },
    "/shouldMatch": { maxLength: 240 },
    "/shouldNotMatch": { maxLength: 160 },
  },
  codeGraphConcepts: ["shell command execution", "raw SQL query"],
  crossChecks: ["path-exists", "semgrep-language-known"],
};
