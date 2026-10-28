import type { HandlerDeps } from "@/lib/api/handlers";
import { busyMap, runningJob } from "@/lib/jobs/tracked";

export const AUTO_BUILD_BUSY_KEY = Symbol.for("harness-studio.auto-build-jobs");

/** The id of the automated build still running for `targetId`, or undefined. */
export function autoBuildBusy(deps: Pick<HandlerDeps, "jobs">, targetId: string) {
  return runningJob(deps.jobs, busyMap(AUTO_BUILD_BUSY_KEY), targetId);
}
