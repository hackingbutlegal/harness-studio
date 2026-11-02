import { evaluate } from "@/lib/components/hooks/evaluate";
import { missingParts, plannedChanges } from "@/lib/components/hooks/generate";
import { decisions, proposeSettings } from "@/lib/components/hooks/guide";
import { propose } from "@/lib/components/hooks/propose";
import { scriptPath } from "@/lib/components/hooks/script";
import { NAME, requireSettings } from "@/lib/components/hooks/settings";
import type { Component, GenCtx } from "@/lib/components/types";
import { planChanges, type GenerationPlan } from "@/lib/generation/apply";

async function plan(ctx: GenCtx): Promise<GenerationPlan> {
  const { cfg, readFile } = ctx;
  const settings = requireSettings(cfg);
  return planChanges(
    plannedChanges(cfg, settings, {
      instruction: await readFile(cfg.agentInstructionFile),
      script: await readFile(scriptPath(settings.job)),
      hooksFile: await readFile(cfg.hooksFile),
    }),
  );
}

function describe(): string {
  return (
    "Hooks make one behavior deterministic where instructions only ask for it. You pick one " +
    "job. Control denies Bash commands that match a pattern, enrich loads a file into every " +
    "session's context, observe appends every tool call to a log, handoff holds a session open " +
    "until it has written a handoff file. It generates one script " +
    "under scripts/hooks/, merges one hook entry into the hooks file without touching other " +
    "hooks or keys, and adds a short instruction block. The live check runs Claude Code with " +
    "that hook and passes only when the stream reports the hook and the effect is seen: a " +
    "denied command, the file's line in the agent's answer, a new log line, or a blocked stop " +
    "followed by the handoff file. It proves one " +
    "event on one input, not other matchers or concurrent calls."
  );
}

/** The Hooks component: one deterministic hook for control, enrichment, observation or handoff. */
export const hooks: Component = {
  name: NAME,
  title: "Hooks",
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
