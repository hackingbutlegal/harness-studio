import type { ProposeSpec } from "@/lib/components/types";

/** What a Claude run needs to propose a model policy from the repo. */
export const propose: ProposeSpec = {
  expert:
    "An engineer reads CLAUDE.md, AGENTS.md and docs/ for the kinds of work the team " +
    "describes, and splits the task into a few types by what the work is: inventory and " +
    "file search, reasoning about a candidate flaw, drafting for a human. Each type gets the " +
    "words a researcher types for it and a band: the floor is the cheapest model known to do " +
    "that work, raised only where a cheaper one fails; the ceiling caps cost. The default " +
    "band stays cautious. The two probes name one cheap type and one expensive type from the " +
    "tasks list (or an app task type), so the check can see different models; a probe naming " +
    "a type that does not exist fails.",
  readingPlan: [
    "CLAUDE.md or AGENTS.md",
    "docs/",
    "README.md for what the project is",
    "the task above",
  ],
  fieldGuide: [
    "default: {floor, ceiling} used when no task type matches; floor no more capable than " +
      "ceiling.",
    "tasks: at most 5 entries {type, description, patterns, floor, ceiling}; types unique.",
    "type: lowercase slug of letters, digits or -, at most 24 characters, named after the work.",
    "description: one clause, at most 60 characters.",
    "patterns: 1 to 4 words a researcher would use for the task, at most 20 characters each; " +
      "advisory only.",
    "floor and ceiling: haiku, sonnet, opus or fable, in that order of capability; floor no " +
      "more capable than ceiling.",
    "probes: {cheap: {type, prompt}, expensive: {type, prompt}}; each type is one of the tasks " +
      "above or an app task type, at most 24 characters; each prompt a one turn request, at " +
      "most 60 characters. Omit for harness-check and exploit-reasoning.",
  ],
  capsSentence:
    "at most 5 tasks; type at most 24 characters, description at most 60, at most 4 patterns " +
    "of 20 each; probe type at most 24 and prompt at most 60.",
  caps: {
    "/tasks": { maxItems: 5 },
    "/tasks/*/type": { maxLength: 24 },
    "/tasks/*/description": { maxLength: 60 },
    "/tasks/*/patterns": { maxItems: 4 },
    "/tasks/*/patterns/*": { maxLength: 20 },
    "/probes/cheap/type": { maxLength: 24 },
    "/probes/cheap/prompt": { maxLength: 60 },
    "/probes/expensive/type": { maxLength: 24 },
    "/probes/expensive/prompt": { maxLength: 60 },
  },
  codeGraphConcepts: [],
  crossChecks: ["probe-type-exists"],
};
