/**
 * Entry point for `POST /api/baseline`: checks the request against the model policy, the
 * budget limit and Claude Code's availability, then starts a capture or compare job.
 */
import { join } from "node:path";

import type { HandlerDeps, Refused } from "@/lib/api/handlers";
import {
  APP_TASK_TYPES,
  bandFor,
  createAgentHost,
  modelFor,
  policyFromConfig,
  withinBand,
  type AgentHost,
} from "@/lib/agent/policy";
import type { ModelAlias } from "@/lib/agent/types";
import { captureJob } from "@/lib/baseline/capture";
import { compareJob } from "@/lib/baseline/compare";
import { readStoredBaseline } from "@/lib/baseline/read";
import type { TargetConfig } from "@/lib/config/target-config";
import type { JobFn } from "@/lib/jobs/job-runner";

export const BASELINE_ACTIONS = ["capture", "compare"] as const;
export type BaselineAction = (typeof BASELINE_ACTIONS)[number];

export const BASELINE_JOB_KINDS = {
  capture: "baseline-capture",
  compare: "baseline-compare",
} as const;

export const DEFAULT_BASELINE_BUDGET_USD = 0.5;
export const MAX_BASELINE_BUDGET_USD = 5;

export interface BaselineRequest {
  action: BaselineAction;
  model?: ModelAlias | undefined;
  maxBudgetUsd?: number | undefined;
}

export type BaselineResult = { jobId: string; detail: string } | Refused;

const BUSY_KEY = Symbol.for("harness-studio.baseline-jobs");

type GlobalWithBusy = typeof globalThis & { [BUSY_KEY]?: Map<string, string> };

/** The running baseline job per target, on `globalThis` so it survives `next dev` reloads. */
function busyJobs(): Map<string, string> {
  const holder = globalThis as GlobalWithBusy;
  holder[BUSY_KEY] ??= new Map();
  return holder[BUSY_KEY];
}

function refuse(cfg: TargetConfig, reason: string): Refused {
  return { refused: cfg.id, reason };
}

function modelRefusal(cfg: TargetConfig, model: ModelAlias): Refused | undefined {
  const band = bandFor(policyFromConfig(cfg), APP_TASK_TYPES.baselineSurvey);
  if (withinBand(model, band)) return undefined;
  return refuse(
    cfg,
    `model ${model} is outside the ${APP_TASK_TYPES.baselineSurvey} band ` +
      `(floor ${band.floor}, ceiling ${band.ceiling}); pick a model in the band`,
  );
}

function captureFn(
  deps: HandlerDeps,
  cfg: TargetConfig,
  host: AgentHost,
  req: BaselineRequest,
): JobFn | Refused {
  const model = req.model ?? modelFor(host.policy, APP_TASK_TYPES.baselineSurvey);
  const maxBudgetUsd = req.maxBudgetUsd ?? DEFAULT_BASELINE_BUDGET_USD;
  if (maxBudgetUsd > MAX_BASELINE_BUDGET_USD) {
    return refuse(
      cfg,
      `budget $${maxBudgetUsd} is over the $${MAX_BASELINE_BUDGET_USD} limit for a baseline ` +
        "survey; lower maxBudgetUsd",
    );
  }
  return modelRefusal(cfg, model) ?? captureJob(deps, cfg, host, { model, maxBudgetUsd });
}

async function compareFn(
  deps: HandlerDeps,
  cfg: TargetConfig,
  host: AgentHost,
  req: BaselineRequest,
): Promise<JobFn | Refused> {
  if (req.model !== undefined || req.maxBudgetUsd !== undefined) {
    return refuse(cfg, "compare re-uses the baseline's model and budget; omit model and budget");
  }
  const { baseline, error } = await readStoredBaseline(deps, cfg);
  if (baseline === null) {
    return refuse(cfg, `no preserved baseline to compare against${error ? `: ${error}` : ""}`);
  }
  if (!baseline.complete) {
    return refuse(cfg, `the baseline is incomplete (${baseline.outcome}); capture it again`);
  }
  return modelRefusal(cfg, baseline.model_requested) ?? compareJob(deps, cfg, host, baseline);
}

function startTracked(deps: HandlerDeps, cfg: TargetConfig, kind: string, fn: JobFn): string {
  const busy = busyJobs();
  const job = deps.jobs.startJob(join(cfg.repoPath, ".work"), kind, async (emit, signal) => {
    try {
      await fn(emit, signal);
    } finally {
      if (busy.get(cfg.id) === job.id) busy.delete(cfg.id);
    }
  });
  busy.set(cfg.id, job.id);
  return job.id;
}

/**
 * Starts a baseline capture or a comparison against the preserved baseline.
 *
 * `capture` runs the survey in safe mode and read-only with the given model (default: the floor of
 * the `baseline-survey` band) and budget (default $0.50, at most $5). `compare` re-runs the
 * baseline's prompt, model and budget with the repo's hooks loaded. One baseline job runs
 * per target at a time.
 *
 * Returns:
 *   `{ jobId, detail }`, or a refusal: a job already running, Claude Code unavailable, a
 *   model outside the band, a budget over the limit, or (compare) no complete verified
 *   baseline.
 *
 * Throws:
 *   Error when `.work/jobs` cannot be created inside the repo.
 */
export async function runBaseline(
  deps: HandlerDeps,
  cfg: TargetConfig,
  req: BaselineRequest,
): Promise<BaselineResult> {
  const running = busyJobs().get(cfg.id);
  if (running !== undefined && deps.jobs.getJob(running)?.state === "running") {
    return refuse(cfg, `baseline job ${running} is still running; wait for it to finish`);
  }
  const availability = await deps.claudeAvailability();
  if (!availability.available) {
    return refuse(cfg, `Claude Code is unavailable: ${availability.reason ?? "unknown reason"}`);
  }
  const host = createAgentHost(deps.agentRunner, deps.claudeAvailability, policyFromConfig(cfg));
  const fn =
    req.action === "capture"
      ? captureFn(deps, cfg, host, req)
      : await compareFn(deps, cfg, host, req);
  if ("refused" in fn) return fn;
  await deps.ensureRepoDir(cfg.repoPath, ".work/jobs");
  const kind = BASELINE_JOB_KINDS[req.action];
  const jobId = startTracked(deps, cfg, kind, fn);
  return { jobId, detail: `${kind} job ${jobId} running` };
}
