import {
  EXAMPLE_CONFIG,
  LIBRARY_RULE_IDS,
  type SecurityBoundariesConfig,
} from "@/lib/components/security-boundaries/config";
import type { Decision } from "@/lib/components/types";
import { allDefault } from "@/lib/components/proposal";
import type { Proposal } from "@/lib/components/types";

/** The decisions behind a set of rules of engagement, in the order to make them. */
export function decisions(): readonly Decision[] {
  return [
    {
      question: "Which library rules apply?",
      why:
        "Each rule is hook-enforced, isolation-enforced or advisory. An advisory rule is " +
        "written down but unproven, so choose it knowing nothing detects a breach.",
      options: LIBRARY_RULE_IDS,
    },
    {
      question: "Which hosts may the agent send requests to?",
      why:
        "Everything else is out of scope. The hook checks hosts it can see; network isolation " +
        "is what limits a script that makes its own requests.",
      default: "none: every host is out of scope",
    },
    {
      question: "Which paths may the agent write under?",
      why: "Writes outside these paths, and anything under .git, are refused.",
      default: "the whole repo",
    },
    {
      question: "What is out of scope, in words?",
      why: "Systems, data or actions the hooks cannot match still belong in the reviewed list.",
    },
    {
      question: "When must the agent stop and report instead of continuing?",
      why: "A stop condition turns a surprise into a report. At least one is required.",
    },
    {
      question: "Do you have rules of your own, and can any be matched on a Bash command?",
      why:
        "A rule with a deny pattern is enforced by the hook and needs an example command the " +
        "pattern matches, so the check can prove it. Without a pattern it is advisory.",
    },
  ];
}

/** A complete example entry. */
function defaultSettings(): SecurityBoundariesConfig {
  return EXAMPLE_CONFIG;
}

/** Proposes the example settings, all from defaults. */
export function proposeSettings(): Proposal {
  return allDefault(defaultSettings());
}
