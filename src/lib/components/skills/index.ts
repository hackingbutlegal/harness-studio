import { evaluate } from "@/lib/components/skills/evaluate";
import { buildPlan, missingParts } from "@/lib/components/skills/generate";
import { decisions, proposeSettings } from "@/lib/components/skills/guide";
import { propose } from "@/lib/components/skills/propose";
import { NAME } from "@/lib/components/skills/settings";
import type { Component } from "@/lib/components/types";

function describe(): string {
  return (
    "A skill is a folder with a SKILL.md that gives the agent a method for a recurring task. " +
    "It improves consistency, not determinism, and it adds no capability: tools still do the " +
    "work. Skills generates .claude/skills/<name>/SKILL.md, by default the handoff-bundle " +
    "procedure that packages a suspected finding (versions, source paths, evidence for and " +
    "against, assumptions, open questions, a readiness level) into a tar.gz for a human to " +
    "review, and a short section in the agent instructions. The live check wraps an exact " +
    "copy of the skill in a throwaway plugin and runs claude plugin eval with one request " +
    "that should trigger the skill and one unrelated request that should not. It is " +
    "established only when the Skill tool fired on the first and not on the second. It does " +
    "not prove the procedure is followed or that a bundle is good."
  );
}

/** The Skills component: a generated SKILL.md and a behavioral trigger check. */
export const skills: Component = {
  name: NAME,
  title: "Skills",
  dependsOn: [],
  evidenceFile: `.work/evidence/${NAME}.md`,
  describe,
  missing: missingParts,
  plan: buildPlan,
  evaluate,
  decisions,
  proposeSettings,
  propose,
};
