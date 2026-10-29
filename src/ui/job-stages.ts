/** Folds a job's events into the stages a page shows: steps per component and the phase. */
import type { JobEvent, JobEventMeta, JobState } from "@/lib/jobs/job-runner";

type StepMeta = Extract<JobEventMeta, { kind: "step" }>;
type PhaseMeta = Extract<JobEventMeta, { kind: "phase" }>;

export type StepState = StepMeta["state"] | "waiting" | "not-run";

export interface Step {
  component: string;
  title: string;
  state: StepState;
  detail: string | null;
}

export interface Stages {
  /** One per planned component, in build order; empty until the first step event. */
  steps: Step[];
  /** The latest phase, or null before any phase event. */
  phase: PhaseMeta["phase"] | null;
  phaseDetail: string | null;
  /** Spend reported so far, or null until a step or phase reports one. */
  costUsd: number | null;
  /** Files written, known once the writing or done phase reports it. */
  written: number | null;
}

/** A row for a component the job has not reached yet, or never reached once it settled. */
function placeholder(settled: boolean): Step {
  return { component: "", title: "", state: settled ? "not-run" : "waiting", detail: null };
}

function applyStep(steps: Step[], meta: StepMeta, settled: boolean): void {
  while (steps.length < meta.total) steps.push(placeholder(settled));
  steps[meta.index] = {
    component: meta.component,
    title: meta.title,
    state: meta.state,
    detail: meta.detail ?? null,
  };
}

function applyPhase(stages: Stages, meta: PhaseMeta): void {
  stages.phase = meta.phase;
  stages.phaseDetail = meta.detail ?? null;
  if (meta.written !== undefined) stages.written = meta.written;
}

/** Once the job settled, a step still waiting or proposing was never finished. */
function closeOpenSteps(steps: Step[]): void {
  for (const step of steps) {
    if (step.state === "waiting" || step.state === "proposing") step.state = "not-run";
  }
}

/**
 * Folds the events of one job into stages.
 *
 * Args:
 *   events: The job's events so far, in order.
 *   state: The job's state; once it is not `running`, unreached steps read `not-run`.
 *
 * Returns:
 *   The steps, the latest phase and its detail, the spend so far and the files written.
 */
export function stagesOf(events: readonly JobEvent[], state: JobState): Stages {
  const settled = state !== "running";
  const stages: Stages = {
    steps: [],
    phase: null,
    phaseDetail: null,
    costUsd: null,
    written: null,
  };
  for (const event of events) {
    const meta = event.meta;
    if (meta === undefined) continue;
    if (meta.costUsd !== undefined) stages.costUsd = meta.costUsd;
    if (meta.kind === "step") applyStep(stages.steps, meta, settled);
    else applyPhase(stages, meta);
  }
  if (settled) closeOpenSteps(stages.steps);
  return stages;
}

/** Seconds between two ISO timestamps, or from `from` until now when `to` is undefined. */
export function elapsedSeconds(from: string, to: string | undefined, now: number): number {
  const start = new Date(from).getTime();
  const end = to === undefined ? now : new Date(to).getTime();
  if (Number.isNaN(start) || Number.isNaN(end)) return 0;
  return Math.max(0, Math.round((end - start) / 1000));
}

/** `0:07`, `1:30`, `12:05`. */
export function clock(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return `${minutes}:${String(rest).padStart(2, "0")}`;
}
