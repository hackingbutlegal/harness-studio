"use client";

import { useEffect, useRef, useState } from "react";

import type { JobEvent } from "@/lib/jobs/job-runner";

/**
 * Follows a job's server-sent events until the stream closes.
 *
 * Args:
 *   jobId: The job to follow; null follows nothing.
 *   onSettled: Called once when the stream ends, which the server does after the job settles.
 *
 * Returns:
 *   The events so far, starting with those in the job's snapshot.
 */
export function useJobEvents(jobId: string | null, onSettled?: () => void): JobEvent[] {
  const [events, setEvents] = useState<JobEvent[]>([]);
  const settledRef = useRef(onSettled);
  useEffect(() => {
    settledRef.current = onSettled;
  }, [onSettled]);
  useEffect(() => {
    if (jobId === null) return;
    setEvents([]);
    const source = new EventSource(`/api/jobs/${encodeURIComponent(jobId)}`);
    source.onmessage = (message: MessageEvent<string>) => {
      try {
        const parsed = JSON.parse(message.data) as { events?: JobEvent[] } & Partial<JobEvent>;
        if (Array.isArray(parsed.events)) setEvents(parsed.events);
        else if (typeof parsed.message === "string") {
          setEvents((prev) => [...prev, { at: parsed.at ?? "", message: parsed.message ?? "" }]);
        }
      } catch {
        setEvents((prev) => [...prev, { at: "", message: message.data }]);
      }
    };
    source.onerror = () => {
      source.close();
      settledRef.current?.();
    };
    return () => source.close();
  }, [jobId]);
  return events;
}
