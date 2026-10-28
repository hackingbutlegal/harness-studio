import type { ProposeSpec } from "@/lib/components/types";

/** What a Claude run needs to propose the research memory from the repo. */
export const propose: ProposeSpec = {
  expert:
    "An engineer puts the threads where the team already keeps notes (docs/, notes/, a " +
    "research directory) and outside anything the build compiles or serves, which the " +
    "include list in tsconfig, the framework's app or pages directory and .gitignore show. " +
    "The seed question is the target's task narrowed to one testable claim about this " +
    "codebase, named after a route, role or module read in a file; the assessment says what " +
    "has been tested so far, which at the start is nothing, and the next action is the first " +
    "concrete request to make. Nothing in the seed is a finding.",
  readingPlan: [
    "top level directories",
    ".gitignore",
    "tsconfig.json include",
    "docs/ and notes/",
    "the entry points the task names",
  ],
  fieldGuide: [
    "threadsDir: directory for the thread index and thr-NNN/ folders, relative to the repo " +
      "and normalized (no leading /, no .., no trailing /), at most 40 characters; threads " +
      "when omitted. Keep it out of the build tree.",
    "seed.question: the first thread's question, one testable claim, at most 160 characters.",
    "seed.assessment: what is known so far, at most 160 characters; optional.",
    "seed.nextAction: the first concrete check to run, at most 160 characters; optional.",
  ],
  capsSentence:
    "threadsDir at most 40 characters; seed question, assessment and nextAction at most 160 " +
    "each.",
  caps: {
    "/threadsDir": { maxLength: 40 },
    "/seed/question": { maxLength: 160 },
    "/seed/assessment": { maxLength: 160 },
    "/seed/nextAction": { maxLength: 160 },
  },
  codeGraphConcepts: [],
  crossChecks: ["threads-dir-outside-build"],
};
