import { instructionBody, mergedHooksFile, wantedHooks } from "@/lib/components/telemetry/generate";
import { schemaDoc } from "@/lib/components/telemetry/schema-doc";
import {
  DECISION_SCRIPT,
  decisionScript,
  LEDGER_SCRIPT,
  ledgerAppendScript,
  SCHEMA_PATH,
} from "@/lib/components/telemetry/script";
import { NAME, requireSettings } from "@/lib/components/telemetry/settings";
import type { GenCtx } from "@/lib/components/types";
import { planChanges, type GenerationPlan } from "@/lib/generation/apply";
import { upsertMarkerBlock } from "@/lib/generation/markers";

/**
 * Plans Telemetry: the instruction block, both scripts, the ledger schema and the hooks file.
 *
 * Throws:
 *   BadRequestError when the config has no telemetry entry, or the hooks file is malformed
 *   (it is named and left unchanged).
 */
export async function plan(ctx: GenCtx): Promise<GenerationPlan> {
  const { cfg, readFile } = ctx;
  const settings = requireSettings(cfg);
  const instructionBefore = await readFile(cfg.agentInstructionFile);
  const hooksBefore = await readFile(cfg.hooksFile);
  return planChanges([
    {
      path: cfg.agentInstructionFile,
      before: instructionBefore,
      after: upsertMarkerBlock(instructionBefore ?? "", NAME, instructionBody(settings)),
    },
    {
      path: LEDGER_SCRIPT,
      before: await readFile(LEDGER_SCRIPT),
      after: ledgerAppendScript(settings),
    },
    { path: DECISION_SCRIPT, before: await readFile(DECISION_SCRIPT), after: decisionScript() },
    { path: SCHEMA_PATH, before: await readFile(SCHEMA_PATH), after: schemaDoc(settings) },
    {
      path: cfg.hooksFile,
      before: hooksBefore,
      after: mergedHooksFile(cfg.hooksFile, hooksBefore, wantedHooks(settings.events)),
    },
  ]);
}
