"use client";

import { useEffect, useRef, useState } from "react";

import type { Job, JobEvent, JobState } from "@/lib/jobs/job-runner";

/** What a page knows about the job it follows: the events and the job's own state. */
export interface JobFollow {
  events: JobEvent[];
  /** The job's state from its snapshot and its final `job <state>` event; null before either. */
  state: JobState | null;
  startedAt: string | null;
  endedAt: string | null;
  error: string | null;
}

const NOTHING: JobFollow = { events: [], state: null, startedAt: null, endedAt: null, error: null };

const FINAL = /^job (done|error|cancelled)$/;

function fromSnapshot(job: Job): JobFollow {
  return {
    events: job.events,
    state: job.state,
    startedAt: job.startedAt,
    endedAt: job.endedAt ?? null,
    error: job.error ?? null,
  };
}

function withEvent(prev: JobFollow, event: JobEvent): JobFollow {
  const final = FINAL.exec(event.message);
  const next: JobFollow = { ...prev, events: [...prev.events, event] };
  if (final !== null) {
    next.state = final[1] as JobState;
    next.endedAt = event.at;
  }
  return next;
}

function parsed(data: string): Job | JobEvent | null {
  try {
    const value = JSON.parse(data) as Partial<Job> & Partial<JobEvent>;
    if (Array.isArray(value.events) && typeof value.state === "string") return value as Job;
    if (typeof value.message === "string")
      return {
        at: value.at ?? "",
        message: value.message,
        ...(value.meta === undefined ? {} : { meta: value.meta }),
      };
    return null;
  } catch {
    return null;
  }
}

/**
 * Follows a job's server-sent events until the stream closes.
 *
 * Args:
 *   jobId: The job to follow; null follows nothing.
 *   onSettled: Called once when the stream ends, which the server does after the job settles.
 *
 * Returns:
 *   The events so far (starting with the job's snapshot), the job's state, start and end
 *   times and error. The final `job <state>` event is kept in the list, so the log shows it.
 */
export function useJobEvents(jobId: string | null, onSettled?: () => void): JobFollow {
  const [follow, setFollow] = useState<JobFollow>(NOTHING);
  const settledRef = useRef(onSettled);
  useEffect(() => {
    settledRef.current = onSettled;
  }, [onSettled]);
  useEffect(() => {
    if (jobId === null) return;
    setFollow(NOTHING);
    const source = new EventSource(`/api/jobs/${encodeURIComponent(jobId)}`);
    source.onmessage = (message: MessageEvent<string>) => {
      const value = parsed(message.data);
      if (value === null) {
        setFollow((prev) => withEvent(prev, { at: "", message: message.data }));
      } else if ("events" in value) {
        setFollow(fromSnapshot(value));
      } else {
        setFollow((prev) => withEvent(prev, value));
      }
    };
    source.onerror = () => {
      source.close();
      settledRef.current?.();
    };
    return () => source.close();
  }, [jobId]);
  return follow;
}
