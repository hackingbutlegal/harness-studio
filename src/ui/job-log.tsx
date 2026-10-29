"use client";

import { useEffect, useState, type ReactNode } from "react";

import type { JobState } from "@/lib/jobs/job-runner";
import { clock, elapsedSeconds } from "@/ui/job-stages";
import type { JobFollow } from "@/ui/use-job-events";

const STATE_WORD: Record<JobState, string> = {
  running: "Running",
  done: "Done",
  error: "Failed",
  cancelled: "Cancelled",
};

/** The current time, ticking once a second while `live` is true. */
function useNow(live: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!live) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [live]);
  return now;
}

/** A rotating arc; `aria-hidden` because the state word beside it says the same thing. */
export function Spinner() {
  return (
    <svg viewBox="0 0 16 16" className="spinner" aria-hidden="true">
      <circle
        cx="8"
        cy="8"
        r="6"
        fill="none"
        stroke="currentColor"
        strokeOpacity="0.25"
        strokeWidth="2"
      />
      <path
        d="M8 2a6 6 0 0 1 6 6"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}

function StatePill({ state }: { state: JobState }) {
  return (
    <span className={`pill pill--${state}`}>
      {state === "running" && <Spinner />}
      {STATE_WORD[state]}
    </span>
  );
}

function Elapsed({ follow }: { follow: JobFollow }) {
  const now = useNow(follow.state === "running");
  if (follow.startedAt === null) return null;
  const seconds = elapsedSeconds(follow.startedAt, follow.endedAt ?? undefined, now);
  return (
    <span className="job__elapsed mono" aria-label="Elapsed time">
      {clock(seconds)}
    </span>
  );
}

function JobHead({ follow, aside }: { follow: JobFollow; aside: ReactNode }) {
  if (follow.state === null) return null;
  return (
    <div className="job__head">
      <StatePill state={follow.state} />
      <Elapsed follow={follow} />
      {aside !== undefined && <span className="job__aside">{aside}</span>}
    </div>
  );
}

function JobLogLines({ follow, open }: { follow: JobFollow; open: boolean }) {
  if (follow.events.length === 0) return null;
  return (
    <details className="job__log" open={open}>
      <summary>
        Log <span className="hint">({follow.events.length} lines)</span>
      </summary>
      <ol className="list-plain joblog mono">
        {follow.events.map((event, index) => (
          <li key={`${event.at}-${index}`}>{event.message}</li>
        ))}
      </ol>
    </details>
  );
}

/**
 * One job as a page shows it: a header with the job's state and elapsed time, the server's
 * detail line, anything the page adds (the automated build's steps), the error when the job
 * failed, and the raw log, which stays available but can start collapsed.
 */
export function JobPanel({
  line,
  follow,
  aside,
  logOpen = true,
  children,
}: {
  line: string | null;
  follow: JobFollow;
  /** Extra header content on the right, such as the spend so far. */
  aside?: ReactNode;
  logOpen?: boolean;
  children?: ReactNode;
}) {
  if (line === null && follow.state === null && follow.events.length === 0) return null;
  return (
    <div className="job">
      <JobHead follow={follow} aside={aside} />
      {line !== null && <p className="job__line">{line}</p>}
      {children}
      {follow.error !== null && <p className="notice notice--error">{follow.error}</p>}
      <JobLogLines follow={follow} open={logOpen} />
    </div>
  );
}
