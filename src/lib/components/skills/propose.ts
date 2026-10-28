import type { ProposeSpec } from "@/lib/components/types";

/** What a Claude run needs to propose a skill and its trigger cases from the repo. */
export const propose: ProposeSpec = {
  expert:
    "An engineer looks at what the team already automates (.claude/skills, .claude/commands, " +
    "runbooks, CONTRIBUTING, CLAUDE.md) and picks one recurring method the task needs that " +
    "nothing covers yet, or keeps the handoff bundle when none stands out. The name is a new " +
    "directory under .claude/skills; one that exists is an open question. The description is " +
    "what the agent reads to decide on loading, so it names the situation in the words a " +
    "user of this repo would use. shouldTrigger is a request such a user would type for this " +
    "repo, shouldNotTrigger a plausible request about the same repo that the skill must " +
    "ignore; both are specific, not generic.",
  readingPlan: [
    ".claude/skills/",
    ".claude/commands/",
    "runbooks or docs/runbooks",
    "CONTRIBUTING.md",
    "CLAUDE.md or AGENTS.md",
  ],
  fieldGuide: [
    "name: the skill directory and frontmatter name, 1 to 64 lowercase letters, digits or " +
      "hyphens, not at the ends; handoff-bundle when omitted.",
    "description: one line the agent reads to decide on loading, at most 300 characters; omit " +
      "for the generated default.",
    "shouldTrigger: a request that must load the skill, at most 160 characters, in this " +
      "repo's terms.",
    "shouldNotTrigger: an unrelated request about this repo that must not load it, at most " +
      "120 characters.",
    "maxCostUsd: spend ceiling for one eval run; 2 when omitted. runs: agent runs per case, " +
      "1 to 5; 1 when omitted.",
  ],
  capsSentence:
    "name at most 64 characters; description at most 300; shouldTrigger at most 160; " +
    "shouldNotTrigger at most 120.",
  caps: {
    "/name": { maxLength: 64 },
    "/description": { maxLength: 300 },
    "/shouldTrigger": { maxLength: 160 },
    "/shouldNotTrigger": { maxLength: 120 },
  },
  codeGraphConcepts: [],
  crossChecks: ["skill-dir-free"],
};
