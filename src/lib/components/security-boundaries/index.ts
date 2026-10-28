import { evaluate } from "@/lib/components/security-boundaries/evaluate";
import {
  generatedFiles,
  hooksFileAfter,
  instructionBody,
  missingParts,
} from "@/lib/components/security-boundaries/generate";
import { decisions, proposeSettings } from "@/lib/components/security-boundaries/guide";
import { propose } from "@/lib/components/security-boundaries/propose";
import { NAME, requireSettings } from "@/lib/components/security-boundaries/settings";
import type { Component, GenCtx } from "@/lib/components/types";
import { planChanges, type GenerationPlan } from "@/lib/generation/apply";
import { upsertMarkerBlock } from "@/lib/generation/markers";

async function plan(ctx: GenCtx): Promise<GenerationPlan> {
  const { cfg, readFile } = ctx;
  const settings = requireSettings(cfg);
  const instructionBefore = await readFile(cfg.agentInstructionFile);
  const hooksBefore = await readFile(cfg.hooksFile);
  const files = await Promise.all(
    generatedFiles(cfg, settings).map(async ({ path, content }) => ({
      path,
      before: await readFile(path),
      after: content,
    })),
  );
  return planChanges([
    {
      path: cfg.agentInstructionFile,
      before: instructionBefore,
      after: upsertMarkerBlock(instructionBefore ?? "", NAME, instructionBody(cfg, settings)),
    },
    ...files,
    { path: cfg.hooksFile, before: hooksBefore, after: hooksFileAfter(cfg, hooksBefore) },
  ]);
}

function describe(): string {
  return (
    "Security Boundaries turns a rules-of-engagement checklist into something enforced. You " +
    "choose rules from a library and add your own, and the studio writes them to the agent " +
    "instruction file as a reviewable block, each labeled hook-enforced, isolation-enforced " +
    "or advisory. For every rule a hook can check, it generates one PreToolUse deny hook: no " +
    "AI attribution in a commit, requests only to in-scope hosts, no writes to the hooks file " +
    "or settings, writes only under in-scope paths, and your own deny patterns. The live check " +
    "runs the hook against crafted calls, then has a real agent try a banned commit and an " +
    "out-of-scope request and confirms nothing landed. It does not prove network isolation, " +
    "and advisory rules stay unproven by construction."
  );
}

/** The Security Boundaries component: rules of engagement with a paired deny hook. */
export const securityBoundaries: Component = {
  name: NAME,
  title: "Security Boundaries",
  dependsOn: ["hooks", "local-validation"],
  evidenceFile: `.work/evidence/${NAME}.md`,
  describe,
  missing: missingParts,
  plan,
  evaluate,
  decisions,
  proposeSettings,
  propose,
};
