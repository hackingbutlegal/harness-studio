"use client";

import Link from "next/link";
import { useCallback, useState } from "react";

import type { ModelAlias } from "@/lib/agent/types";
import type { TargetView } from "@/lib/api/views";
import { api, errorText } from "@/ui/api";
import { JobLog } from "@/ui/job-log";
import { Skeleton } from "@/ui/skeleton";
import { useToken } from "@/ui/token-context";
import { useJobEvents } from "@/ui/use-job-events";
import { useLoad } from "@/ui/use-load";

function useAutoBuild(targetId: string, onSettled: () => void) {
  const { token } = useToken();
  const [line, setLine] = useState<string | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [settled, setSettled] = useState(false);
  const events = useJobEvents(jobId, () => {
    setBusy(false);
    setSettled(true);
    setLine((current) => (current === null ? null : current.replace(/ running$/, " finished")));
    onSettled();
  });
  const start = (model: ModelAlias) => {
    if (token === null) return;
    setBusy(true);
    setSettled(false);
    setLine(null);
    api.autoBuild(token, targetId, model).then(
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
  return { token, start, busy, settled, line, events };
}

function AutoBuildBody({ view, reload }: { view: TargetView; reload: () => void }) {
  const run = useAutoBuild(view.config.id, reload);
  const [model, setModel] = useState<ModelAlias>(view.autoBuild.defaultModel);
  const id = encodeURIComponent(view.config.id);
  const blocked = run.token === null || run.busy || !view.claude.available;
  return (
    <>
      <section className="field hero">
        <Link href={`/targets/${id}`}>{view.config.label}</Link>
        <h1>Build the harness with Claude</h1>
        <p className="hint">
          Files are written to <code className="mono">{view.config.studioPath}</code>; the repo is
          never changed.
        </p>
        <p>
          One run proposes settings for every recommended component in build order, each prompt
          seeing the settings saved so far. It saves what validates, then writes the files. Settings
          you already saved are kept. A proposal that fails validation is left on the Build page
          with its fields marked.
        </p>
      </section>
      <section className="sheet" aria-labelledby="auto-heading">
        <h2 id="auto-heading">Run</h2>
        <div className="actions">
          <label htmlFor="auto-model">Model</label>
          <select
            id="auto-model"
            className="input"
            value={model}
            onChange={(event) => setModel(event.target.value as ModelAlias)}
            disabled={run.busy}
          >
            {view.autoBuild.models.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="button"
            disabled={blocked}
            onClick={() => run.start(model)}
          >
            {run.busy ? "Building" : "Build the harness with Claude"}
          </button>
          <span className="hint">
            {view.claude.available
              ? `Roughly $0.05 to $0.30 per component on sonnet, several times that on opus; budget ` +
                `capped per component. The code graph is indexed first when it is stale.`
              : `Claude Code is unavailable: ${view.claude.reason ?? "unknown reason"}`}
          </span>
        </div>
        {run.token === null && <p className="hint">Paste the token at the top to run.</p>}
        <JobLog line={run.line} events={run.events} />
        {run.settled && (
          <p>
            Review the settings on <Link href={`/targets/${id}/build`}>Build</Link>, or see each
            component&apos;s state on the <Link href={`/targets/${id}`}>dashboard</Link>.
          </p>
        )}
      </section>
    </>
  );
}

/** The automated build page: one button, a model picker, and the live job log. */
export function AutoBuildPage({ targetId }: { targetId: string }) {
  const fetchView = useCallback(() => api.target(targetId), [targetId]);
  const [view, reload] = useLoad(fetchView);
  if (view.status === "loading") return <Skeleton label="Loading target" rows={3} />;
  if (view.status === "error") {
    return (
      <p className="notice notice--error">
        Could not load target {targetId}: {view.message} <Link href="/">Back to targets</Link>
      </p>
    );
  }
  return <AutoBuildBody view={view.data} reload={reload} />;
}
