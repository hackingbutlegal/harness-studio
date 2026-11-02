import type { ProposeSpec } from "@/lib/components/types";

/** What a Claude run needs to propose the two trigger requests from the repo. */
export const propose: ProposeSpec = {
  expert:
    "The skill is fixed: handoff-bundle packages a suspected finding (versions, source " +
    "paths, evidence for and against, assumptions, open questions, a readiness level) for " +
    "independent manual review. An engineer reads what the repo is and how its team talks " +
    "about findings (README, CONTRIBUTING, SECURITY.md, CLAUDE.md, any runbooks), then writes " +
    "shouldTrigger as the request a user of this repo would type when a finding is ready to " +
    "hand to a reviewer, naming a concrete part of this repo, and shouldNotTrigger as a " +
    "plausible request about the same repo that has nothing to do with packaging a finding. " +
    "Both are specific to this repo, not generic.",
  readingPlan: ["README.md", "CONTRIBUTING.md", "SECURITY.md", "CLAUDE.md or AGENTS.md"],
  fieldGuide: [
    "shouldTrigger: a request that must load the skill, at most 160 characters, in this " +
      "repo's terms.",
    "shouldNotTrigger: an unrelated request about this repo that must not load it, at most " +
      "120 characters.",
    "maxCostUsd: spend ceiling for one eval run; 2 when omitted. runs: agent runs per case, " +
      "1 to 5; 1 when omitted.",
  ],
  capsSentence: "shouldTrigger at most 160 characters; shouldNotTrigger at most 120.",
  caps: {
    "/shouldTrigger": { maxLength: 160 },
    "/shouldNotTrigger": { maxLength: 120 },
  },
  codeGraphConcepts: [],
  crossChecks: ["skill-dir-free"],
};
