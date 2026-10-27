import { randomUUID } from "node:crypto";
import { join } from "node:path";

import { z } from "zod";

import type { HandlerDeps, LabResult } from "@/lib/api/handlers";
import type { Adapter } from "@/lib/adapters/types";
import type { TargetConfig } from "@/lib/config/target-config";

export const LAB_ACTIONS = ["start", "stop", "status"] as const;
export type LabAction = (typeof LAB_ACTIONS)[number];

/** Repo-relative record of the run this app started; only that run is ever stopped. */
export const LAB_RUN_FILE = ".work/lab-run.json";

const labRunSchema = z.object({
  runId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/),
  startedAt: z.string(),
});

type LabRun = z.infer<typeof labRunSchema>;

async function readLabRun(deps: HandlerDeps, cfg: TargetConfig): Promise<LabRun | undefined> {
  const text = await deps.readRepoFile(cfg.repoPath, LAB_RUN_FILE);
  if (text === null) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new Error(`Invalid JSON in ${LAB_RUN_FILE} of ${cfg.repoPath}; delete it to reset`, {
      cause: error,
    });
  }
  const parsed = labRunSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(
      `Invalid ${LAB_RUN_FILE} in ${cfg.repoPath}: ${z.prettifyError(parsed.error)}; ` +
        "delete it to reset",
    );
  }
  return parsed.data;
}

async function startLab(
  deps: HandlerDeps,
  cfg: TargetConfig,
  adapter: Adapter,
): Promise<LabResult> {
  const existing = await readLabRun(deps, cfg);
  if (existing !== undefined) {
    const reason = `run ${existing.runId} is already recorded in ${LAB_RUN_FILE}; stop it first`;
    return { refused: cfg.id, reason };
  }
  const runId = randomUUID();
  const record: LabRun = { runId, startedAt: deps.now().toISOString() };
  await deps.writeRepoFile(cfg.repoPath, LAB_RUN_FILE, `${JSON.stringify(record, null, 2)}\n`);
  const job = deps.jobs.startJob(join(cfg.repoPath, ".work"), "lab-start", async (emit) => {
    emit(`starting run ${runId}`);
    const started = await adapter.start(cfg, runId, deps.run);
    emit(`started run ${started.runId} (${started.label})`);
  });
  return { running: false, detail: `start job ${job.id} running`, jobId: job.id };
}

async function stopLab(deps: HandlerDeps, cfg: TargetConfig, adapter: Adapter): Promise<LabResult> {
  const record = await readLabRun(deps, cfg);
  if (record === undefined) {
    const reason = "no app-started run to stop (adopted resources are never stopped)";
    return { refused: cfg.id, reason };
  }
  const { runId } = record;
  const job = deps.jobs.startJob(join(cfg.repoPath, ".work"), "lab-stop", async (emit) => {
    emit(`stopping run ${runId}`);
    await adapter.stop(cfg, runId, deps.run);
    await deps.removeRepoFile(cfg.repoPath, LAB_RUN_FILE);
    emit(`stopped run ${runId}`);
  });
  return { running: true, detail: `stop job ${job.id} running`, jobId: job.id };
}

/**
 * Runs one lab action against a target's runtime.
 *
 * `status` asks the adapter directly. `start` records a fresh run id in
 * `.work/lab-run.json` and starts the runtime in a `lab-start` job. `stop` stops only the
 * recorded run, in a `lab-stop` job, then removes the record.
 *
 * Returns:
 *   The adapter's status, a status naming the started job with its `jobId`, or a refusal
 *   when starting while a run is recorded or stopping when none is.
 *
 * Throws:
 *   Error when the adapter is unknown or `.work/lab-run.json` is malformed.
 */
export async function runLab(
  deps: HandlerDeps,
  cfg: TargetConfig,
  action: LabAction,
): Promise<LabResult> {
  const adapter = deps.getAdapter(cfg.orchestration.adapter);
  if (action === "status") return adapter.status(cfg, deps.run);
  if (action === "start") return startLab(deps, cfg, adapter);
  return stopLab(deps, cfg, adapter);
}
