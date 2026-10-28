import { EXAMPLE_CONFIG, type MemoryConfig } from "@/lib/components/memory/config";
import type { Decision } from "@/lib/components/types";
import type { TargetConfig } from "@/lib/config/target-config";
import { allDefault } from "@/lib/components/proposal";
import type { Proposal } from "@/lib/components/types";

/** The decisions behind a research memory, in the order to make them. */
export function decisions(): readonly Decision[] {
  return [
    {
      question: "Where do the threads live in the repo?",
      why:
        "The instruction file points every session at one index. Keep the directory where the " +
        "team reviews files, and out of anything the target's build reads.",
      default: "threads",
    },
    {
      question: "What is the first thread's question?",
      why:
        "A thread is one testable claim. A question narrow enough to produce evidence keeps " +
        "the thread from becoming a notebook.",
      default: "the target's task",
    },
    {
      question: "What counts as one atomic check?",
      why:
        "One evidence record holds one check: the conditions, the request, the response and a " +
        "separate look at the target's state. Repeating the single request that mattered is " +
        "worth saving; the hundred that came before it are not.",
    },
    {
      question: "When is a thread closed, and what reopens it?",
      why:
        "Closed work needs a condition for reopening it, such as a new target revision or an " +
        "observation that contradicts the assessment.",
    },
  ];
}

/** A complete example entry. */
function defaultSettings(): MemoryConfig {
  return EXAMPLE_CONFIG;
}

/** Proposes the example settings, with the target's task as the first thread's question. */
export function proposeSettings(cfg: TargetConfig): Proposal {
  const base = defaultSettings();
  if (cfg.task === "") return allDefault(base);
  const proposal = allDefault({ ...base, seed: { ...base.seed, question: cfg.task } });
  proposal.sources["/seed/question"] = "detected";
  return proposal;
}
