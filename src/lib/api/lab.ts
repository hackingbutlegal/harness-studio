import { randomUUID } from "node:crypto";
import { join } from "node:path";

import type { HandlerDeps, LabResult } from "@/lib/api/handlers";
import type { Adapter } from "@/lib/adapters/types";
import type { RunRecord } from "@/lib/config/app-store";
import type { TargetConfig } from "@/lib/config/target-config";
import type { JobFn } from "@/lib/jobs/job-runner";

export const LAB_ACTIONS = ["start", "stop", "status"] as const;
export type LabAction = (typeof LAB_ACTIONS)[number];

/** Job kinds that drive the adapter; cancelling one could leave a half-started run. */
export const LAB_JOB_KINDS: readonly string[] = ["lab-start", "lab-stop"];

const LOCKS_KEY = Symbol.for("harness-studio.lab-locks");

type GlobalWithLocks = typeof globalThis & { [LOCKS_KEY]?: Map<string, Promise<void>> };

function locks(): Map<string, Promise<void>> {
  const holder = globalThis as GlobalWithLocks;
  holder[LOCKS_KEY] ??= new Map();
  return holder[LOCKS_KEY];
}

/** Runs `fn` after every earlier call for the same key has settled. */
async function serialized<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const held = locks();
  const result = (held.get(key) ?? Promise.resolve()).then(fn);
  const tail = result.then(
    () => undefined,
    () => undefined,
  );
  held.set(key, tail);
  await tail;
  if (held.get(key) === tail) held.delete(key);
  return result;
}

function recordedReason(deps: HandlerDeps, record: RunRecord): string {
  const job = deps.jobs.getJob(record.jobId);
  const which = job === undefined ? "is unknown" : `is ${job.state}`;
  return (
    `run ${record.runId} was recorded by job ${record.jobId}, which ${which}; ` +
    "run stop to clear it"
  );
}

function busyReason(deps: HandlerDeps, record: RunRecord): string | undefined {
  if (deps.jobs.getJob(record.jobId)?.state !== "running") return undefined;
  return `job ${record.jobId} is still running for run ${record.runId}; wait for it to finish`;
}

/**
 * Starts a lab job and records it as the run's current job before any work happens.
 *
 * The job waits for the record write; if that write fails the job errors without doing
 * anything, so no resources are ever started or stopped without a record.
 */
async function startRecordedJob(
  deps: HandlerDeps,
  cfg: TargetConfig,
  base: Omit<RunRecord, "jobId">,
  work: { kind: "lab-start" | "lab-stop"; fn: JobFn },
): Promise<string> {
  await deps.ensureRepoDir(cfg.studioPath, ".work/jobs");
  let markRecorded: (ok: boolean) => void = () => {};
  const recorded = new Promise<boolean>((resolve) => {
    markRecorded = resolve;
  });
  const job = deps.jobs.startJob(join(cfg.studioPath, ".work"), work.kind, async (emit, signal) => {
    if (!(await recorded)) {
      throw new Error(`the lab run record for ${cfg.id} could not be written; nothing was done`);
    }
    await work.fn(emit, signal);
  });
  try {
    await deps.writeRunRecord(cfg.id, { ...base, jobId: job.id });
    markRecorded(true);
  } catch (error) {
    markRecorded(false);
    throw error;
  }
  return job.id;
}

async function startLab(
  deps: HandlerDeps,
  cfg: TargetConfig,
  adapter: Adapter,
): Promise<LabResult> {
  const existing = await deps.readRunRecord(cfg.id);
  if (existing !== undefined) {
    const reason = busyReason(deps, existing) ?? recordedReason(deps, existing);
    return { refused: cfg.id, reason };
  }
  const runId = randomUUID();
  const base = { runId, startedAt: deps.now().toISOString() };
  const jobId = await startRecordedJob(deps, cfg, base, {
    kind: "lab-start",
    fn: async (emit) => {
      emit(`starting run ${runId}`);
      const started = await adapter.start(cfg, runId, deps.run);
      emit(`started run ${started.runId} (${started.label})`);
    },
  });
  return { running: false, detail: `start job ${jobId} running`, jobId };
}

async function stopLab(deps: HandlerDeps, cfg: TargetConfig, adapter: Adapter): Promise<LabResult> {
  const record = await deps.readRunRecord(cfg.id);
  if (record === undefined) {
    const reason = "no app-started run to stop (adopted resources are never stopped)";
    return { refused: cfg.id, reason };
  }
  const busy = busyReason(deps, record);
  if (busy !== undefined) return { refused: cfg.id, reason: busy };
  const { runId, startedAt } = record;
  const jobId = await startRecordedJob(
    deps,
    cfg,
    { runId, startedAt },
    {
      kind: "lab-stop",
      fn: async (emit) => {
        emit(`stopping run ${runId}`);
        await adapter.stop(cfg, runId, deps.run);
        await deps.removeRunRecord(cfg.id);
        emit(`stopped run ${runId}`);
      },
    },
  );
  return { running: true, detail: `stop job ${jobId} running`, jobId };
}

/**
 * Runs one lab action against a target's runtime.
 *
 * `status` asks the adapter directly. `start` and `stop` are serialized per target and
 * refused while the run's recorded job is still running. `start` records a fresh run id
 * in the app store and starts the runtime in a `lab-start` job. `stop` stops only the
 * recorded run, in a `lab-stop` job, then removes the record. Nothing in the target repo
 * decides what gets stopped.
 *
 * A `no-runtime` target has nothing to start or stop, so those actions are refused and no
 * run record is written.
 *
 * Returns:
 *   The adapter's status, a status naming the started job with its `jobId`, or a refusal
 *   when a job is still running, when starting while a run is recorded, or when stopping
 *   with no recorded run.
 *
 * Throws:
 *   Error when the adapter is unknown, the run record is malformed, or `.work/jobs`
 *   cannot be created inside the repo.
 */
export async function runLab(
  deps: HandlerDeps,
  cfg: TargetConfig,
  action: LabAction,
): Promise<LabResult> {
  const adapter = deps.getAdapter(cfg.orchestration.adapter);
  if (action !== "status" && cfg.orchestration.adapter === "no-runtime") {
    const reason = `no managed runtime for this target; nothing to ${action} (use Check status)`;
    return { refused: cfg.id, reason };
  }
  if (action === "status") return adapter.status(cfg, deps.run);
  if (action === "start") return serialized(cfg.id, () => startLab(deps, cfg, adapter));
  return serialized(cfg.id, () => stopLab(deps, cfg, adapter));
}
