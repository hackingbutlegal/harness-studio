import { decisions, proposeSettings } from "@/lib/components/model-routing/guide";
import { propose } from "@/lib/components/model-routing/propose";
import { evaluate } from "@/lib/components/model-routing/evaluate";
import {
  instructionBody,
  missingParts,
  policyJson,
  POLICY_PATH,
} from "@/lib/components/model-routing/generate";
import { NAME, requireSettings } from "@/lib/components/model-routing/settings";
import type { Component, GenCtx } from "@/lib/components/types";
import { planChanges, type GenerationPlan } from "@/lib/generation/apply";
import { upsertMarkerBlock } from "@/lib/generation/markers";

async function plan(ctx: GenCtx): Promise<GenerationPlan> {
  const { cfg, readFile } = ctx;
  requireSettings(cfg);
  const instructionPath = cfg.agentInstructionFile;
  const instructionBefore = await readFile(instructionPath);
  return planChanges([
    {
      path: instructionPath,
      before: instructionBefore,
      after: upsertMarkerBlock(instructionBefore ?? "", NAME, instructionBody(cfg)),
    },
    { path: POLICY_PATH, before: await readFile(POLICY_PATH), after: policyJson(cfg) },
  ]);
}

function describe(): string {
  return (
    "Model Routing gives each kind of task a band: the cheapest model that is acceptable and " +
    "the most capable one allowed. It writes the policy to .work/model-policy.json and " +
    "tells the researcher to start at the floor, move up only when the output is not enough " +
    "and say why, and never go above the ceiling. The studio enforces its own copy of the " +
    "policy where the harness chooses a model: its own runs, subagent model settings and " +
    "--model on a single run. Inside one interactive session the band is advice. The live " +
    "check makes two governed one-turn runs, one cheap and one expensive, and reads the " +
    "Telemetry ledger to see which model each actually used. It passes only when both are " +
    "inside their bands and the cheap one is no more capable than the expensive one."
  );
}

/** The Model Routing component: a per-task model band, enforced on the studio's own runs. */
export const modelRouting: Component = {
  name: NAME,
  title: "Model Routing",
  dependsOn: ["telemetry"],
  evidenceFile: `.work/evidence/${NAME}.md`,
  describe,
  missing: missingParts,
  plan,
  evaluate,
  decisions,
  proposeSettings,
  propose,
};
