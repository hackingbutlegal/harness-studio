"use client";

import type { useJobEvents } from "@/ui/use-job-events";

/** The job's detail line and its streamed events, once there are any. */
export function JobLog({
  line,
  events,
}: {
  line: string | null;
  events: ReturnType<typeof useJobEvents>;
}) {
  return (
    <>
      {line !== null && <p className="mono">{line}</p>}
      {events.length > 0 && (
        <ol className="list-plain joblog mono">
          {events.map((event, index) => (
            <li key={`${event.at}-${index}`}>{event.message}</li>
          ))}
        </ol>
      )}
    </>
  );
}
