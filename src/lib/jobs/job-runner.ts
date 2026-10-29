/**
 * Long-running job runner with persisted state and event subscription.
 *
 * Container starts, readiness polling and agent runs take minutes, so they run as jobs: each
 * job's state is written to `<workDir>/jobs/<id>.json` after every event, subscribers receive
 * events as they happen (the SSE route feeds from `subscribe`), and `cancelJob` aborts the
 * job's `AbortSignal`.
 *
 * The registry lives on `globalThis` under `Symbol.for("harness-studio.jobs")`. `next dev`
 * re-evaluates modules on hot reload, and a module-level map would silently orphan every
 * running job; the global slot survives re-evaluation.
 */
import { randomUUID } from "node:crypto";
import { join } from "node:path";

import { writeFileAtomic } from "@/lib/fs/atomic";

export type JobState = "running" | "done" | "error" | "cancelled";

/**
 * Structured detail on an event, for pages that show a job as stages rather than lines. A
 * `step` is one component of the automated build; a `phase` is a stage of the whole job.
 */
export type JobEventMeta =
  | {
      kind: "step";
      component: string;
      title: string;
      index: number;
      total: number;
      state: "proposing" | "saved" | "kept" | "left";
      detail?: string;
      /** Spend so far, after this step when it has ended. */
      costUsd?: number;
    }
  | {
      kind: "phase";
      phase: "indexing" | "planning" | "writing" | "done";
      detail?: string;
      costUsd?: number;
      written?: number;
    };

export interface JobEvent {
  at: string;
  message: string;
  meta?: JobEventMeta;
}

export interface Job {
  id: string;
  kind: string;
  state: JobState;
  events: JobEvent[];
  startedAt: string;
  endedAt?: string;
  /** Error message; set only when `state` is `error`. */
  error?: string;
}

export type Emit = (message: string, meta?: JobEventMeta) => void;

export type JobFn = (emit: Emit, signal: AbortSignal) => Promise<void>;

interface JobEntry {
  job: Job;
  controller: AbortController;
  subscribers: Set<(e: JobEvent) => void>;
  workDir: string;
  settled: boolean;
  persistQueued: boolean;
  persistChain: Promise<void>;
  persistError: unknown;
  done: Promise<void>;
}

const REGISTRY_KEY = Symbol.for("harness-studio.jobs");
const KIND_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

type GlobalWithRegistry = typeof globalThis & { [REGISTRY_KEY]?: Map<string, JobEntry> };

function registry(): Map<string, JobEntry> {
  const holder = globalThis as GlobalWithRegistry;
  holder[REGISTRY_KEY] ??= new Map();
  return holder[REGISTRY_KEY];
}

function copyJob(job: Job): Job {
  return structuredClone(job);
}

function jobFilePath(workDir: string, id: string): string {
  return join(workDir, "jobs", `${id}.json`);
}

async function writeJobFile(workDir: string, job: Job): Promise<void> {
  await writeFileAtomic(jobFilePath(workDir, job.id), `${JSON.stringify(job, null, 2)}\n`);
}

/**
 * Queues a write of the job's latest state; writes are serialized and coalesced.
 *
 * A failed write is logged and remembered until a later write succeeds, so `persistError`
 * always reflects the most recent write.
 */
function schedulePersist(entry: JobEntry): void {
  if (entry.persistQueued) return;
  entry.persistQueued = true;
  entry.persistChain = entry.persistChain.then(async () => {
    entry.persistQueued = false;
    const path = jobFilePath(entry.workDir, entry.job.id);
    try {
      await writeJobFile(entry.workDir, entry.job);
      entry.persistError = undefined;
    } catch (error) {
      entry.persistError = new Error(`Failed to write job file ${path}`, { cause: error });
      console.error(`Job ${entry.job.id}: failed to write ${path}`, error);
    }
  });
}

function notify(entry: JobEntry, event: JobEvent): void {
  for (const subscriber of entry.subscribers) {
    try {
      subscriber(event);
    } catch (error) {
      entry.subscribers.delete(subscriber);
      console.error(`Job ${entry.job.id}: subscriber threw and was removed`, error);
    }
  }
}

function emitEvent(entry: JobEntry, message: string, meta?: JobEventMeta): void {
  if (entry.settled) return;
  const event: JobEvent = { at: new Date().toISOString(), message };
  if (meta !== undefined) event.meta = meta;
  entry.job.events.push(event);
  notify(entry, event);
  schedulePersist(entry);
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function settle(entry: JobEntry, failure: { error: string } | undefined): void {
  const { job } = entry;
  entry.settled = true;
  if (entry.controller.signal.aborted) {
    job.state = "cancelled";
  } else if (failure) {
    job.state = "error";
    job.error = failure.error;
  } else {
    job.state = "done";
  }
  job.endedAt = new Date().toISOString();
  notify(entry, { at: job.endedAt, message: `job ${job.state}` });
  entry.subscribers.clear();
  schedulePersist(entry);
}

async function run(entry: JobEntry, fn: JobFn): Promise<void> {
  let failure: { error: string } | undefined;
  try {
    await fn((message, meta) => emitEvent(entry, message, meta), entry.controller.signal);
  } catch (error) {
    failure = { error: describeError(error) };
  }
  settle(entry, failure);
  await entry.persistChain;
}

/**
 * Starts a job and returns immediately; `fn` runs in the background.
 *
 * The job is `done` when `fn` resolves, `error` when it rejects, and `cancelled` whenever
 * `cancelJob` aborted the signal before `fn` settled, however `fn` settled.
 *
 * Args:
 *   workDir: The `.work` directory; state is written to `<workDir>/jobs/<id>.json`.
 *   kind: Lowercase slug describing the job, such as `container-start`.
 *   fn: The work. It should stop promptly once `signal.aborted` becomes true.
 *
 * Throws:
 *   Error naming the kind if it is not a lowercase slug.
 */
export function startJob(workDir: string, kind: string, fn: JobFn): Job {
  if (!KIND_PATTERN.test(kind)) {
    throw new Error(
      `Invalid job kind ${JSON.stringify(kind)}: expected a lowercase slug (a-z, 0-9, -)`,
    );
  }
  const job: Job = {
    id: randomUUID(),
    kind,
    state: "running",
    events: [],
    startedAt: new Date().toISOString(),
  };
  const entry: JobEntry = {
    job,
    controller: new AbortController(),
    subscribers: new Set(),
    workDir,
    settled: false,
    persistQueued: false,
    persistChain: Promise.resolve(),
    persistError: undefined,
    done: Promise.resolve(),
  };
  registry().set(job.id, entry);
  schedulePersist(entry);
  entry.done = run(entry, fn);
  return copyJob(job);
}

/** Aborts a running job's signal. No-op for unknown or settled jobs. */
export function cancelJob(id: string): void {
  const entry = registry().get(id);
  if (!entry || entry.settled) return;
  entry.controller.abort();
}

/** Returns a copy of the job, or undefined if the id is unknown. */
export function getJob(id: string): Job | undefined {
  const entry = registry().get(id);
  return entry ? copyJob(entry.job) : undefined;
}

/**
 * Subscribes to a job's future events.
 *
 * When the job settles, the callback receives a final `job <state>` event and is removed.
 * If the job has already settled, the callback receives that final event synchronously and
 * the returned unsubscribe function is a no-op, so a late SSE reconnect ends instead of hanging.
 * A callback that throws is removed and the error is logged.
 *
 * Returns:
 *   A function that unsubscribes the callback.
 *
 * Throws:
 *   Error naming the id if no such job exists.
 */
export function subscribe(id: string, cb: (e: JobEvent) => void): () => void {
  const entry = registry().get(id);
  if (!entry) throw new Error(`Cannot subscribe: unknown job id ${JSON.stringify(id)}`);
  if (entry.settled) {
    const { job } = entry;
    try {
      cb({ at: job.endedAt ?? new Date().toISOString(), message: `job ${job.state}` });
    } catch (error) {
      console.error(`Job ${job.id}: subscriber threw on settled job`, error);
    }
    return () => {};
  }
  entry.subscribers.add(cb);
  return () => {
    entry.subscribers.delete(cb);
  };
}

/**
 * Resolves with the final job once the job has settled and its final state is on disk.
 *
 * Throws:
 *   Error if the id is unknown or the final state could not be written.
 */
export async function waitForJob(id: string): Promise<Job> {
  const entry = registry().get(id);
  if (!entry) throw new Error(`Cannot wait: unknown job id ${JSON.stringify(id)}`);
  await entry.done;
  if (entry.persistError !== undefined) {
    throw new Error(`Job ${id} finished but its state could not be saved`, {
      cause: entry.persistError,
    });
  }
  return copyJob(entry.job);
}
