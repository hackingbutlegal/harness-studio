/**
 * Entry point for `POST /api/auto-build`: checks the model against the `settings-proposal`
 * band and Claude Code's availability, refuses while another job works on the target, then
 * starts the automated build job.
 */
import type { HandlerDeps, Refused } from "@/lib/api/handlers";
import {
  APP_TASK_TYPES,
  bandFor,
  createAgentHost,
  policyFromConfig,
  withinBand,
} from "@/lib/agent/policy";
import type { ModelAlias } from "@/lib/agent/types";
import { AUTO_BUILD_BUSY_KEY, autoBuildBusy } from "@/lib/auto-build/busy";
import { autoBuildJob } from "@/lib/auto-build/job";
import { AUTO_BUILD_DEFAULT_MODEL, budgetFor } from "@/lib/auto-build/model";
import type { TargetConfig } from "@/lib/config/target-config";
import { busyMap, startTracked } from "@/lib/jobs/tracked";
import { codeGraphBusy } from "@/lib/settings-proposal/code-graph/run";
import { proposalBusy } from "@/lib/settings-proposal/run";

export const AUTO_BUILD_JOB_KIND = "auto-build";

export type AutoBuildResult = { jobId: string; detail: string } | Refused;

function otherJob(deps: HandlerDeps, cfg: TargetConfig): string | undefined {
  const own = autoBuildBusy(deps, cfg.id);
  if (own !== undefined) return `automated build ${own} is still running`;
  const proposal = proposalBusy(deps, cfg.id);
  if (proposal !== undefined) return `settings proposal job ${proposal} is still running`;
  const index = codeGraphBusy(deps, cfg.id);
  if (index !== undefined) return `code graph job ${index} is still running`;
  return undefined;
}

/**
 * Starts the automated build (job kind `auto-build`).
 *
 * Returns:
 *   `{ jobId, detail }`, or a refusal: another job on the target, a model outside the
 *   `settings-proposal` band, or Claude Code unavailable.
 */
export async function runAutoBuild(
  deps: HandlerDeps,
  cfg: TargetConfig,
  req: { model?: ModelAlias | undefined },
): Promise<AutoBuildResult> {
  const refuse = (reason: string): Refused => ({ refused: cfg.id, reason });
  const busy = otherJob(deps, cfg);
  if (busy !== undefined) return refuse(`${busy}; wait for it to finish`);
  const model = req.model ?? AUTO_BUILD_DEFAULT_MODEL;
  const band = bandFor(policyFromConfig(cfg), APP_TASK_TYPES.settingsProposal);
  if (!withinBand(model, band)) {
    return refuse(
      `model ${model} is outside the ${APP_TASK_TYPES.settingsProposal} band ` +
        `(floor ${band.floor}, ceiling ${band.ceiling}); pick a model in the band`,
    );
  }
  const availability = await deps.claudeAvailability();
  if (!availability.available) {
    return refuse(`Claude Code is unavailable: ${availability.reason ?? "unknown reason"}`);
  }
  const host = createAgentHost(
    deps.agentRunner,
    deps.claudeAvailability,
    policyFromConfig(cfg),
    deps.pluginEval,
  );
  await deps.ensureRepoDir(cfg.studioPath, ".work/jobs");
  const holder = { id: "" };
  const fn = autoBuildJob(deps, cfg, host, {
    model,
    maxBudgetUsd: budgetFor(model),
    jobId: () => holder.id,
  });
  holder.id = startTracked(deps.jobs, cfg, AUTO_BUILD_JOB_KIND, fn, busyMap(AUTO_BUILD_BUSY_KEY));
  return { jobId: holder.id, detail: `${AUTO_BUILD_JOB_KIND} job ${holder.id} running` };
}
