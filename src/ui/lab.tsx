"use client";

import { useState } from "react";

import type { LabAction } from "@/lib/api/lab";
import { api, errorText } from "@/ui/api";
import { useToken } from "@/ui/token-context";
import { useJobEvents } from "@/ui/use-job-events";

const ACTIONS: { action: LabAction; label: string }[] = [
  { action: "status", label: "Check status" },
  { action: "start", label: "Start lab" },
  { action: "stop", label: "Stop lab" },
];

/** Status, start and stop for the target's runtime. Stop touches only a run the studio started. */
export function LabControls({ targetId }: { targetId: string }) {
  const { token } = useToken();
  const [line, setLine] = useState<string | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const act = async (action: LabAction) => {
    if (token === null) return;
    setBusy(true);
    try {
      const result = await api.lab(token, targetId, action);
      if ("refused" in result) setLine(`Refused: ${result.reason}`);
      else {
        setLine(`${result.running ? "Running" : "Not running"}: ${result.detail}`);
        setJobId(result.jobId ?? null);
      }
    } catch (error) {
      setLine(errorText(error));
    } finally {
      setBusy(false);
    }
  };
  const events = useJobEvents(jobId, () => {
    setJobId(null);
    void act("status");
  });
  return (
    <section className="sheet" aria-labelledby="lab-heading">
      <h2 id="lab-heading">Lab</h2>
      <p className="hint">
        Against a stack you started yourself, use Check status, not Start. Stop only touches a run
        the studio started.
      </p>
      <div className="actions">
        {ACTIONS.map(({ action, label }) => (
          <button
            key={action}
            type="button"
            className={action === "status" ? "button" : "button button--quiet"}
            disabled={token === null || busy}
            onClick={() => void act(action)}
          >
            {label}
          </button>
        ))}
      </div>
      {line !== null && <p className="mono">{line}</p>}
      {events.length > 0 && (
        <ol className="list-plain joblog mono">
          {events.map((event, index) => (
            <li key={`${event.at}-${index}`}>{event.message}</li>
          ))}
        </ol>
      )}
    </section>
  );
}
