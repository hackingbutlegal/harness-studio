import { decisions, proposeSettings } from "@/lib/components/external-integrations/guide";
import { propose } from "@/lib/components/external-integrations/propose";
import { evaluate } from "@/lib/components/external-integrations/evaluate";
import { instructionBody, missingParts } from "@/lib/components/external-integrations/generate";
import { ghFactScript, SCRIPT_PATH } from "@/lib/components/external-integrations/script";
import { NAME, requireSettings } from "@/lib/components/external-integrations/settings";
import type { Component, GenCtx } from "@/lib/components/types";
import { planChanges, type GenerationPlan } from "@/lib/generation/apply";
import { upsertMarkerBlock } from "@/lib/generation/markers";

async function plan(ctx: GenCtx): Promise<GenerationPlan> {
  const { cfg, readFile } = ctx;
  const settings = requireSettings(cfg);
  const instructionPath = cfg.agentInstructionFile;
  const instructionBefore = await readFile(instructionPath);
  return planChanges([
    {
      path: instructionPath,
      before: instructionBefore,
      after: upsertMarkerBlock(instructionBefore ?? "", NAME, instructionBody(cfg, settings)),
    },
    {
      path: SCRIPT_PATH,
      before: await readFile(SCRIPT_PATH),
      after: ghFactScript(cfg.repoPath, settings),
    },
  ]);
}

function describe(): string {
  return (
    "External Integrations answers a question the local checkout cannot, such as the default " +
    "branch or the last push on GitHub, with one bounded request to the GitHub API: " +
    "unauthenticated, or through the gh CLI's login when the config says so for a private " +
    "repo. It generates scripts/gh-fact.sh and instructions that make the agent start " +
    "every external fact with its question, check the repo's identity first, and treat old " +
    "records as stale. The live check sends the same request and passes only on a 2xx status, " +
    "a full_name equal to the repo's slug, and every required field. A transport failure, a " +
    "wrong identity or a missing field is reported as blocked, not as a pass."
  );
}

/** The External Integrations component: a bounded GitHub fact fetcher and its live check. */
export const externalIntegrations: Component = {
  name: NAME,
  title: "External Integrations",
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
