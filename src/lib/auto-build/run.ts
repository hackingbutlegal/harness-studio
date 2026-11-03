/**
 * Entry point for `POST /api/auto-build`: checks the model against the `settings-proposal`
 * band, the requested components against the registry and the target's recommendations, and
 * Claude Code's availability, refuses while another job works on the target, then starts the
 * automated build job.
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
import { autoBuildJob, plannedComponents } from "@/lib/auto-build/job";
import { AUTO_BUILD_DEFAULT_MODEL, budgetFor } from "@/lib/auto-build/model";
import { COMPONENT_NAMES, isComponentName, type ComponentName } from "@/lib/components/registry";
import type { TargetConfig } from "@/lib/config/target-config";
import { busyMap, startTracked } from "@/lib/jobs/tracked";
import { codeGraphBusy } from "@/lib/settings-proposal/code-graph/run";
import { proposalBusy } from "@/lib/settings-proposal/run";

export const AUTO_BUILD_JOB_KIND = "auto-build";

export type AutoBuildResult = { jobId: string; detail: string } | Refused;

type Subset = { names: ComponentName[] | undefined } | { refusal: string };

function otherJob(deps: HandlerDeps, cfg: TargetConfig): string | undefined {
  const own = autoBuildBusy(deps, cfg.id);
  if (own !== undefined) return `automated build ${own} is still running`;
  const proposal = proposalBusy(deps, cfg.id);
  if (proposal !== undefined) return `settings proposal job ${proposal} is still running`;
  const index = codeGraphBusy(deps, cfg.id);
  if (index !== undefined) return `code graph job ${index} is still running`;
  return undefined;
}

function bandRefusal(cfg: TargetConfig, model: ModelAlias): string | undefined {
  const band = bandFor(policyFromConfig(cfg), APP_TASK_TYPES.settingsProposal);
  if (withinBand(model, band)) return undefined;
  return (
    `model ${model} is outside the ${APP_TASK_TYPES.settingsProposal} band ` +
    `(floor ${band.floor}, ceiling ${band.ceiling}); pick a model in the band`
  );
}

/**
 * Checks the requested components: every name registered and recommended for the target.
 *
 * Returns:
 *   The names in build order, `names: undefined` when no subset was requested, or why the
 *   request is refused.
 */
async function subsetOf(
  deps: HandlerDeps,
  cfg: TargetConfig,
  requested: readonly string[] | undefined,
): Promise<Subset> {
  if (requested === undefined) return { names: undefined };
  const unknown = requested.filter((name) => !isComponentName(name));
  if (unknown.length > 0) {
    return {
      refusal:
        `unknown component(s) ${unknown.join(", ")}; ` +
        `expected names from: ${COMPONENT_NAMES.join(", ")}`,
    };
  }
  const known = requested.filter(isComponentName);
  const { names, skipped } = await plannedComponents(deps, cfg, known);
  const left = known.filter((name) => !names.includes(name));
  if (left.length === 0) return { names };
  const why = skipped.length > 0 ? skipped.join("; ") : `${left.join(", ")} has no settings`;
  return { refusal: `not recommended for target ${cfg.id}: ${why}; leave ${left.join(", ")} out` };
}

/** The line returned with the job id; it ends in `running` and names a requested subset. */
function detailLine(jobId: string, names: readonly ComponentName[] | undefined): string {
  const subset = names === undefined ? "" : ` (${names.join(", ")})`;
  return `${AUTO_BUILD_JOB_KIND} job ${jobId}${subset} running`;
}

/**
 * Starts the automated build (job kind `auto-build`).
 *
 * Args:
 *   req: `model` defaults to opus. `components` limits the build to those names, which must
 *     be registered and recommended for the target; every recommended component when absent.
 *
 * Returns:
 *   `{ jobId, detail }`, or a refusal: another job on the target, a model outside the
 *   `settings-proposal` band, an unknown or not recommended component, or Claude Code
 *   unavailable.
 */
export async function runAutoBuild(
  deps: HandlerDeps,
  cfg: TargetConfig,
  req: { model?: ModelAlias | undefined; components?: readonly string[] | undefined },
): Promise<AutoBuildResult> {
  const refuse = (reason: string): Refused => ({ refused: cfg.id, reason });
  const busy = otherJob(deps, cfg);
  if (busy !== undefined) return refuse(`${busy}; wait for it to finish`);
  const model = req.model ?? AUTO_BUILD_DEFAULT_MODEL;
  const outside = bandRefusal(cfg, model);
  if (outside !== undefined) return refuse(outside);
  const subset = await subsetOf(deps, cfg, req.components);
  if ("refusal" in subset) return refuse(subset.refusal);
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
    ...(subset.names === undefined ? {} : { components: subset.names }),
  });
  holder.id = startTracked(deps.jobs, cfg, AUTO_BUILD_JOB_KIND, fn, busyMap(AUTO_BUILD_BUSY_KEY));
  return { jobId: holder.id, detail: detailLine(holder.id, subset.names) };
}
