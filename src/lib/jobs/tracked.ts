/**
 * One running job per target for a job family (baseline, code graph index). The map of
 * running job ids lives on `globalThis` under a caller-chosen symbol so it survives
 * `next dev` module re-evaluation, like the job registry itself.
 */
import { join } from "node:path";

import type { getJob, JobFn, startJob } from "@/lib/jobs/job-runner";

export interface Jobs {
  startJob: typeof startJob;
  getJob: typeof getJob;
}

type GlobalWithBusy = typeof globalThis & Record<symbol, Map<string, string> | undefined>;

/** The map of running job ids per target under `key`, created on first use. */
export function busyMap(key: symbol): Map<string, string> {
  const holder = globalThis as GlobalWithBusy;
  holder[key] ??= new Map();
  return holder[key];
}

/** The id of the job in `busy` still running for `targetId`, or undefined. */
export function runningJob(jobs: Jobs, busy: Map<string, string>, targetId: string) {
  const running = busy.get(targetId);
  if (running === undefined || jobs.getJob(running)?.state !== "running") return undefined;
  return running;
}

/**
 * Starts `fn` as a job under `<studioPath>/.work` and records it in `busy` for `targetId`
 * until it settles. The caller has already checked `runningJob` and created `.work/jobs`.
 *
 * Returns:
 *   The job id.
 */
export function startTracked(
  jobs: Jobs,
  target: { id: string; studioPath: string },
  kind: string,
  fn: JobFn,
  busy: Map<string, string>,
): string {
  const job = jobs.startJob(join(target.studioPath, ".work"), kind, async (emit, signal) => {
    try {
      await fn(emit, signal);
    } finally {
      if (busy.get(target.id) === job.id) busy.delete(target.id);
    }
  });
  busy.set(target.id, job.id);
  return job.id;
}
