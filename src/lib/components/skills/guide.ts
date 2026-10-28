import {
  DEFAULT_MAX_COST_USD,
  DEFAULT_SKILL_NAME,
  EXAMPLE_CONFIG,
  MAX_DESCRIPTION_CHARS,
  type SkillsConfig,
} from "@/lib/components/skills/config";
import type { Decision } from "@/lib/components/types";
import { allDefault } from "@/lib/components/proposal";
import type { Proposal } from "@/lib/components/types";

/** The decisions behind a skill, in the order to make them. */
export function decisions(): readonly Decision[] {
  return [
    {
      question: "What recurring task does the skill give a method for?",
      why:
        "A skill makes the method consistent; it does not make it deterministic, and it adds no " +
        "capability. The default packages a suspected finding for independent manual review.",
      default: "the handoff bundle",
    },
    {
      question: "What should the skill be called?",
      why:
        "The name is the directory and the frontmatter name, at most 64 lowercase letters, " +
        "digits or hyphens, and the key the eval looks for.",
      default: DEFAULT_SKILL_NAME,
    },
    {
      question: "When should the agent load it?",
      why:
        "The description is all the agent sees before loading the skill, so it decides " +
        `triggering. At most ${MAX_DESCRIPTION_CHARS} characters, on one line.`,
      default: "when a suspected finding needs to be packaged for independent manual review",
    },
    {
      question: "Which request must trigger it, and which unrelated request must not?",
      why:
        "The live check runs exactly these two requests. A skill that also fires on unrelated " +
        "work is as wrong as one that never fires.",
    },
    {
      question: "How much may one eval run spend?",
      why: "The run stops at this ceiling and the check reports blocked.",
      default: `${DEFAULT_MAX_COST_USD} USD`,
    },
  ];
}

/** A complete example entry. */
function defaultSettings(): SkillsConfig {
  return { ...EXAMPLE_CONFIG };
}

/** Proposes the example settings, all from defaults. */
export function proposeSettings(): Proposal {
  return allDefault(defaultSettings());
}
