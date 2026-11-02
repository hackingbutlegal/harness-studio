import {
  DEFAULT_MAX_COST_USD,
  EXAMPLE_CONFIG,
  SKILL_NAME,
  type SkillsConfig,
} from "@/lib/components/skills/config";
import type { Decision } from "@/lib/components/types";
import { allDefault } from "@/lib/components/proposal";
import type { Proposal } from "@/lib/components/types";

/** The decisions behind the skill check, in the order to make them. */
export function decisions(): readonly Decision[] {
  return [
    {
      question: "What does the skill give a method for?",
      why:
        "A skill makes a method consistent; it does not make it deterministic, and it adds no " +
        `capability. This component generates one skill, \`${SKILL_NAME}\`, which packages a ` +
        "suspected finding for independent manual review. Its name, description and body are " +
        "fixed together, so the description the agent reads to decide on loading always " +
        "matches what the body does.",
      default: SKILL_NAME,
    },
    {
      question: "Which request must trigger it?",
      why:
        "The live check runs exactly this request and expects the Skill tool to fire. Write it " +
        "the way a user of this repo would ask for a finding to be packaged.",
    },
    {
      question: "Which unrelated request must not trigger it?",
      why:
        "A skill that also fires on unrelated work is as wrong as one that never fires. Pick a " +
        "plausible request about this repo that has nothing to do with packaging a finding.",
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
