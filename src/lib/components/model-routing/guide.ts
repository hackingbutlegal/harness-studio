import { EXAMPLE_CONFIG, type ModelRoutingConfig } from "@/lib/components/model-routing/config";
import type { Decision } from "@/lib/components/types";
import { allDefault } from "@/lib/components/proposal";
import type { Proposal } from "@/lib/components/types";

/** The decisions behind a model policy, in the order to make them. */
export function decisions(): readonly Decision[] {
  return [
    {
      question: "Which kinds of task does the research split into?",
      why:
        "Each task type gets its own band. Name the types by what the work is, such as file " +
        "search or exploit reasoning, and give each a few words a researcher would use.",
    },
    {
      question: "What is the cheapest model acceptable for each type?",
      why:
        "The floor is where every task starts. Higher floors cost more on every run, so set " +
        "one only where the cheaper models fail the task.",
      options: ["haiku", "sonnet", "opus", "fable"],
    },
    {
      question: "What is the most capable model each type may use?",
      why: "The ceiling caps cost and is the line the studio refuses to cross on its own runs.",
      options: ["haiku", "sonnet", "opus", "fable"],
    },
    {
      question: "Which band covers a task that matches no type?",
      why: "The default band is used when no task type is named, so it should be a cautious one.",
      default: "haiku..sonnet",
    },
    {
      question: "Which two task types should the live check run?",
      why:
        "One cheap and one expensive type, so the ledger can show the two runs used " +
        "different models when their bands differ.",
      default: "harness-check and exploit-reasoning",
    },
  ];
}

/** A complete example entry. */
function defaultSettings(): ModelRoutingConfig {
  return EXAMPLE_CONFIG;
}

/** Proposes the example settings, all from defaults. */
export function proposeSettings(): Proposal {
  return allDefault(defaultSettings());
}
