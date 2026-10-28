import type { ProposeSpec } from "@/lib/components/types";
import { COMMAND_PATTERN } from "@/lib/settings-proposal/schema";

/** What a Claude run needs to propose named recipes from the repo. */
export const propose: ProposeSpec = {
  expert:
    "An engineer takes the commands both CI and the README run, spelled as the repo's " +
    "package manager spells them, and names each by its script name. A script that only " +
    "exists in package.json but is run nowhere else does not earn a recipe. A command that " +
    "needs a shell (a pipe, an env prefix) is left out and raised as an open question.",
  readingPlan: [
    "package.json scripts",
    "justfile",
    "Makefile",
    "Taskfile.yml",
    ".github/workflows/*.yml",
    "README.md",
    "CONTRIBUTING.md",
    "scripts/",
  ],
  fieldGuide: [
    "commands: 1 to 6 recipes, each {name, command, description, safe?}; names unique.",
    "name: lowercase slug starting with a letter, at most 24 characters; not status, lab-up, " +
      "readiness, stop or gh-fact, and not starting with filter- or scan-.",
    "command: plain argv run without a shell, at most 80 characters: words split on " +
      "whitespace, quotes group. No pipes, &&, ;, redirects, $VAR or NAME=value prefixes. " +
      "Spell it with the detected package manager.",
    "description: one short clause, at most 60 characters.",
    "safe: true only when the command reads and changes nothing (tests, lint, typecheck, a " +
      "--check, a status or log tail). Omit it otherwise; never mark build, format, install, " +
      "dev, start, deploy, migrate or anything that writes.",
  ],
  capsSentence:
    "at most 6 commands; name at most 24 characters, command at most 80, description at " +
    "most 60.",
  caps: {
    "/commands": { maxItems: 6 },
    "/commands/*/name": { maxLength: 24 },
    "/commands/*/command": { maxLength: 80, pattern: COMMAND_PATTERN },
    "/commands/*/description": { maxLength: 60 },
  },
  codeGraphConcepts: [],
  crossChecks: ["script-exists", "safe-looks-mutating"],
};
