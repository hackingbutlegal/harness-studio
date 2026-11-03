/**
 * Entry point for `POST /api/settings-proposal`: refuses when it cannot run safely, then
 * starts the proposal job for one component of one target.
 */
import type { HandlerDeps, Refused } from "@/lib/api/handlers";
import { APP_TASK_TYPES, createAgentHost, modelFor, policyFromConfig } from "@/lib/agent/policy";
import { getComponent, type ComponentName } from "@/lib/components/registry";
import { componentConfigSchema, type TargetConfig } from "@/lib/config/target-config";
import { autoBuildBusy } from "@/lib/auto-build/busy";
import { busyMap, runningJob, startTracked } from "@/lib/jobs/tracked";
import { codeGraphBusy } from "@/lib/settings-proposal/code-graph/run";
import { proposalJob } from "@/lib/settings-proposal/job";
import { DEFAULT_BUDGET_USD } from "@/lib/settings-proposal/request";

export const PROPOSAL_JOB_KIND = "settings-proposal";

export type SettingsProposalResult = { jobId: string; detail: string } | Refused;

const BUSY_KEY = Symbol.for("harness-studio.settings-proposal-jobs");

function busyKey(targetId: string, component: ComponentName): string {
  return `${targetId}:${component}`;
}

/** The id of a proposal job still running for any component of `targetId`, or undefined. */
export function proposalBusy(deps: Pick<HandlerDeps, "jobs">, targetId: string) {
  const busy = busyMap(BUSY_KEY);
  for (const key of busy.keys()) {
    if (!key.startsWith(`${targetId}:`)) continue;
    const running = runningJob(deps.jobs, busy, key);
    if (running !== undefined) return running;
  }
  return undefined;
}

function refusal(deps: HandlerDeps, cfg: TargetConfig, component: ComponentName) {
  const refuse = (reason: string): Refused => ({ refused: cfg.id, reason });
  const own = runningJob(deps.jobs, busyMap(BUSY_KEY), busyKey(cfg.id, component));
  if (own !== undefined) return refuse(`proposal job ${own} for ${component} is still running`);
  const index = codeGraphBusy(deps, cfg.id);
  if (index !== undefined) return refuse(`code graph job ${index} is still running; wait for it`);
  const auto = autoBuildBusy(deps, cfg.id);
  if (auto !== undefined) return refuse(`automated build ${auto} is still running; wait for it`);
  if (componentConfigSchema(component) === undefined) {
    return refuse(`${component} has no settings to propose`);
  }
  return undefined;
}

/**
 * Starts a settings proposal job (kind `settings-proposal`) for one component. The model is
 * the floor of the `settings-proposal` band (sonnet by default) and the budget is $0.50.
 *
 * Returns:
 *   `{ jobId, detail }`, or a refusal: a proposal for that component or an index job for the
 *   target still running, no settings schema, or Claude Code unavailable.
 *
 * Throws:
 *   Error when `.work/jobs` cannot be created inside the repo.
 */
export async function runSettingsProposal(
  deps: HandlerDeps,
  cfg: TargetConfig,
  component: ComponentName,
): Promise<SettingsProposalResult> {
  const refused = refusal(deps, cfg, component);
  if (refused !== undefined) return refused;
  const availability = await deps.claudeAvailability();
  if (!availability.available) {
    return {
      refused: cfg.id,
      reason: `Claude Code is unavailable: ${availability.reason ?? "unknown reason"}`,
    };
  }
  const host = createAgentHost(
    deps.agentRunner,
    deps.claudeAvailability,
    policyFromConfig(cfg),
    deps.pluginEval,
  );
  const model = modelFor(host.policy, APP_TASK_TYPES.settingsProposal);
  await deps.ensureRepoDir(cfg.studioPath, ".work/jobs");
  const holder = { id: "" };
  const fn = proposalJob(deps, cfg, host, {
    component: getComponent(component),
    model,
    maxBudgetUsd: DEFAULT_BUDGET_USD,
    jobId: () => holder.id,
  });
  const target = { id: busyKey(cfg.id, component), studioPath: cfg.studioPath };
  holder.id = startTracked(deps.jobs, target, PROPOSAL_JOB_KIND, fn, busyMap(BUSY_KEY));
  return { jobId: holder.id, detail: `${PROPOSAL_JOB_KIND} job ${holder.id} running` };
}
