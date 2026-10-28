import type { ProposeSpec } from "@/lib/components/types";
import { COMMAND_PATTERN } from "@/lib/settings-proposal/schema";

/** What a Claude run needs to propose context filters from the repo. */
export const propose: ProposeSpec = {
  expert:
    "An engineer picks the commands whose raw output is too long to read: the test runner " +
    "with a reporter that prints failures, the log tail of a compose service, a dependency " +
    "listing. For each, the command is spelled as the repo runs it, with the one question its " +
    "output must answer, and a jq program when the command can emit JSON (a --json or " +
    "reporter flag seen in its docs or config) or a grep pattern otherwise. The predicate is " +
    "text that is present whenever the answer is, such as the failure marker the runner " +
    "prints. A command that needs a shell, or whose output format no file shows, is an open " +
    "question.",
  readingPlan: [
    "package.json scripts",
    "vitest.config.* or jest.config.* for reporters",
    "compose.yaml or docker-compose.yml for service names",
    "the logging setup",
    ".github/workflows/*.yml",
  ],
  fieldGuide: [
    "filters: 1 to 4 filters, each {name, question, command, filter, predicate}; names unique.",
    "name: lowercase slug of letters, digits or -, at most 24 characters; it names " +
      "scripts/filter-<name>.sh.",
    "question: what the filtered output answers, at most 80 characters.",
    "command: the noisy command as plain argv run without a shell, at most 80 characters; the " +
      "first word is the program, no pipes, &&, redirects, $VAR or NAME=value prefixes.",
    'filter: {kind: "jq", expr} keeps what the jq program emits and needs JSON output; ' +
      '{kind: "grep", pattern} keeps lines matching an extended regular expression on one ' +
      "line. expr and pattern at most 80 characters; a jq program must not start with -.",
    'predicate: {kind: "contains", text} requires the text in the filtered output; ' +
      '{kind: "jq", test} requires jq -e <test> to succeed. text and test at most 40 ' +
      "characters.",
  ],
  capsSentence:
    "at most 4 filters; name at most 24 characters; question, command, expr and pattern at " +
    "most 80 each; text and test at most 40.",
  caps: {
    "/filters": { maxItems: 4 },
    "/filters/*/name": { maxLength: 24 },
    "/filters/*/question": { maxLength: 80 },
    "/filters/*/command": { maxLength: 80, pattern: COMMAND_PATTERN },
    "/filters/*/filter/expr": { maxLength: 80 },
    "/filters/*/filter/pattern": { maxLength: 80 },
    "/filters/*/predicate/text": { maxLength: 40 },
    "/filters/*/predicate/test": { maxLength: 40 },
  },
  codeGraphConcepts: ["structured logging output", "test runner reporter"],
  crossChecks: ["script-exists", "jq-needs-json"],
};
