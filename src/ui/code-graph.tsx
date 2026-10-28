"use client";

import { useState } from "react";

import type { TargetView } from "@/lib/api/views";
import { api, errorText } from "@/ui/api";
import { codeGraphLine } from "@/ui/code-graph-line";
import { useToken } from "@/ui/token-context";
import { useJobEvents } from "@/ui/use-job-events";

/** The `Code graph` entry of the target header's meta list. */
export function CodeGraphMeta({ view }: { view: TargetView }) {
  return (
    <div>
      <dt>Code graph</dt>
      <dd>{codeGraphLine(view.codeGraph)}</dd>
    </div>
  );
}

/**
 * The "Index code graph" button and its job log. The button needs the token and is
 * disabled while the index is current, since the job would only report that.
 */
export function CodeGraphControls({
  view,
  onSettled,
}: {
  view: TargetView;
  onSettled: () => void;
}) {
  const { token } = useToken();
  const [line, setLine] = useState<string | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const events = useJobEvents(jobId, () => {
    setBusy(false);
    // The server's detail line ends in "running" (see runCodeGraphIndex); the log says how it ended.
    setLine((current) => (current === null ? null : current.replace(/ running$/, " finished")));
    onSettled();
  });
  const start = () => {
    if (token === null) return;
    setBusy(true);
    api.indexCodeGraph(token, view.config.id).then(
      (result) => {
        if ("refused" in result) {
          setLine(`Refused: ${result.reason}`);
          setBusy(false);
        } else {
          setLine(result.detail);
          setJobId(result.jobId);
        }
      },
      (error: unknown) => {
        setLine(errorText(error));
        setBusy(false);
      },
    );
  };
  const current = view.codeGraph.status === "current";
  return (
    <div className="field">
      <div className="actions">
        <button
          type="button"
          className="button button--quiet"
          disabled={token === null || busy || current}
          onClick={start}
        >
          {busy ? "Indexing the code graph" : "Index code graph"}
        </button>
        <span className="hint">
          Builds the GitNexus index under .gitnexus/ (excluded from git) so settings proposals can
          cite flows and symbols. Runs again after a new commit.
        </span>
      </div>
      {line !== null && <p className="mono">{line}</p>}
      {events.length > 0 && (
        <ol className="list-plain joblog mono">
          {events.map((event, index) => (
            <li key={`${event.at}-${index}`}>{event.message}</li>
          ))}
        </ol>
      )}
    </div>
  );
}
