/**
 * Entry point for `POST /api/code-graph`: starts the index job for a target, one at a time.
 */
import type { HandlerDeps, Refused } from "@/lib/api/handlers";
import type { TargetConfig } from "@/lib/config/target-config";
import { busyMap, runningJob, startTracked } from "@/lib/jobs/tracked";
import { indexJob } from "@/lib/settings-proposal/code-graph/index-job";
import { autoBuildBusy } from "@/lib/auto-build/busy";
import { proposalBusy } from "@/lib/settings-proposal/run";

export const CODE_GRAPH_JOB_KIND = "code-graph-index";

export type CodeGraphResult = { jobId: string; detail: string } | Refused;

const BUSY_KEY = Symbol.for("harness-studio.code-graph-jobs");

/** The id of the index job still running for `targetId`, or undefined. */
export function codeGraphBusy(deps: Pick<HandlerDeps, "jobs">, targetId: string) {
  return runningJob(deps.jobs, busyMap(BUSY_KEY), targetId);
}

/**
 * Starts the code graph index job (kind `code-graph-index`) for a target.
 *
 * Returns:
 *   `{ jobId, detail }`, or a refusal when an index job for the target is still running.
 *
 * Throws:
 *   Error when `.work/jobs` cannot be created inside the repo.
 */
export async function runCodeGraphIndex(
  deps: HandlerDeps,
  cfg: TargetConfig,
): Promise<CodeGraphResult> {
  const running = codeGraphBusy(deps, cfg.id);
  if (running !== undefined) {
    return {
      refused: cfg.id,
      reason: `code graph job ${running} is still running; wait for it to finish`,
    };
  }
  const auto = autoBuildBusy(deps, cfg.id);
  if (auto !== undefined) {
    return {
      refused: cfg.id,
      reason: `automated build ${auto} is still running; wait for it to finish`,
    };
  }
  const proposal = proposalBusy(deps, cfg.id);
  if (proposal !== undefined) {
    return {
      refused: cfg.id,
      reason: `settings proposal job ${proposal} is still running; wait for it to finish`,
    };
  }
  await deps.ensureRepoDir(cfg.studioPath, ".work/jobs");
  const fn = indexJob(deps, cfg);
  const jobId = startTracked(deps.jobs, cfg, CODE_GRAPH_JOB_KIND, fn, busyMap(BUSY_KEY));
  return { jobId, detail: `${CODE_GRAPH_JOB_KIND} job ${jobId} running` };
}
