import { evaluate } from "@/lib/components/memory/evaluate";
import { missingParts, planMemory } from "@/lib/components/memory/generate";
import { decisions, proposeSettings } from "@/lib/components/memory/guide";
import { propose } from "@/lib/components/memory/propose";
import { NAME, requireSettings } from "@/lib/components/memory/settings";
import type { Component, GenCtx } from "@/lib/components/types";
import type { GenerationPlan } from "@/lib/generation/apply";

async function plan(ctx: GenCtx): Promise<GenerationPlan> {
  return planMemory(ctx, requireSettings(ctx.cfg));
}

function describe(): string {
  return (
    "Memory keeps research state in files so a later session can use it. It generates a " +
    "thread index, one seed thread and an evidence record in the book's shape, plus " +
    "instructions that make the agent read the index first, record one atomic check per " +
    "evidence file, update the index row, and answer 'what was tested' from the records. " +
    "The live check writes a canary thread whose evidence holds a random value, starts a " +
    "fresh headless agent at the index and passes only if the stream shows a Read of the " +
    "evidence file and the answer carries the value. It does not prove the agent follows " +
    "the pointer unprompted in a real session."
  );
}

/** The Memory component: thread index, evidence records and a live retrieval check. */
export const memory: Component = {
  name: NAME,
  title: "Memory",
  dependsOn: [],
  evidenceFile: `.work/evidence/${NAME}.md`,
  describe,
  missing: missingParts,
  plan,
  evaluate,
  decisions,
  proposeSettings,
  propose,
};
