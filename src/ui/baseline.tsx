"use client";

import { useState } from "react";

import type { BaselineResult } from "@/lib/api/handlers";
import type { TargetView } from "@/lib/api/views";
import type { ModelAlias } from "@/lib/agent/types";
import type { BaselineRecord } from "@/lib/baseline/record";
import { api, errorText } from "@/ui/api";
import { shortTime } from "@/ui/settings";
import { useToken } from "@/ui/token-context";
import { useJobEvents } from "@/ui/use-job-events";

function ClaudeLine({ claude }: { claude: TargetView["claude"] }) {
  if (claude.available) {
    return (
      <p className="hint">Claude Code {claude.version ?? "(version not reported)"} answers.</p>
    );
  }
  return (
    <p className="notice notice--error">
      Claude Code is unavailable: {claude.reason ?? "no reason reported"}. Nothing can be captured
      until it answers.
    </p>
  );
}

function cost(value: number | null): string {
  return value === null ? "not reported" : `$${value.toFixed(4)}`;
}

function BaselineCard({ record }: { record: BaselineRecord }) {
  return (
    <dl className="meta">
      <div>
        <dt>Captured</dt>
        <dd>
          <time dateTime={record.captured_at}>{shortTime(record.captured_at)}</time>
          {record.complete ? "" : ` (incomplete: ${record.outcome})`}
        </dd>
      </div>
      <div>
        <dt>Revision</dt>
        <dd className="mono">{record.target_revision.slice(0, 12)}</dd>
      </div>
      <div>
        <dt>Model</dt>
        <dd>{record.models.length > 0 ? record.models.join(", ") : record.model_requested}</dd>
      </div>
      <div>
        <dt>Cost</dt>
        <dd>
          {cost(record.cost_usd)} of ${record.max_budget_usd}
        </dd>
      </div>
      <div>
        <dt>Tool calls</dt>
        <dd>{record.tool_calls.length}</dd>
      </div>
    </dl>
  );
}

function BaselineFiles({ targetId, files }: { targetId: string; files: string[] }) {
  const [open, setOpen] = useState<{ path: string; text: string } | null>(null);
  const show = async (path: string) => {
    try {
      const file = await api.file(targetId, path);
      setOpen({ path, text: file.truncated ? `${file.content}\n[truncated]` : file.content });
    } catch (error) {
      setOpen({ path, text: errorText(error) });
    }
  };
  if (files.length === 0) return null;
  return (
    <div className="field">
      <div className="actions">
        {files.map((path) => (
          <button
            key={path}
            type="button"
            className="button button--quiet mono"
            onClick={() => void show(path)}
          >
            {path}
          </button>
        ))}
      </div>
      {open !== null && (
        <div className="field">
          <h3 className="mono">{open.path}</h3>
          <pre className="file">{open.text}</pre>
        </div>
      )}
    </div>
  );
}

interface Controls {
  view: TargetView;
  busy: boolean;
  start: (call: (token: string) => Promise<BaselineResult>) => void;
}

function CaptureControls({ view, busy, start }: Controls) {
  const { token } = useToken();
  const { models, defaultBudgetUsd, maxBudgetUsd, baseline } = view.baseline;
  const [model, setModel] = useState<ModelAlias | undefined>(models[0]);
  const [budget, setBudget] = useState(String(defaultBudgetUsd));
  const id = view.config.id;
  const blocked = token === null || busy || !view.claude.available;
  const canCompare = baseline?.complete === true;
  return (
    <div className="actions">
      <label htmlFor="baseline-model">Model</label>
      <select
        id="baseline-model"
        className="input"
        value={model}
        onChange={(event) => setModel(event.target.value as ModelAlias)}
      >
        {models.map((m) => (
          <option key={m} value={m}>
            {m}
          </option>
        ))}
      </select>
      <label htmlFor="baseline-budget">Budget (USD)</label>
      <input
        id="baseline-budget"
        className="input input--mono"
        type="number"
        min="0.01"
        max={maxBudgetUsd}
        step="0.05"
        value={budget}
        onChange={(event) => setBudget(event.target.value)}
      />
      <button
        type="button"
        className="button"
        disabled={blocked || model === undefined}
        onClick={() => model && start((t) => api.captureBaseline(t, id, model, Number(budget)))}
      >
        Capture baseline
      </button>
      <button
        type="button"
        className="button button--quiet"
        disabled={blocked || !canCompare}
        onClick={() => start((t) => api.compareBaseline(t, id))}
      >
        Compare against baseline
      </button>
    </div>
  );
}

function DeltaLines({ text }: { text: string }) {
  return (
    <ul className="list-plain">
      {text.split("\n").map((line, index) => (
        <li key={`${index}-${line}`}>{line}</li>
      ))}
    </ul>
  );
}

/**
 * The preserved baseline: Claude Code's availability, the record, capture and compare
 * controls, the job log and the report's baseline lines.
 */
export function BaselineSheet({ view, onSettled }: { view: TargetView; onSettled: () => void }) {
  const { token } = useToken();
  const [line, setLine] = useState<string | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const events = useJobEvents(jobId, () => {
    setBusy(false);
    // The server's detail line ends in "running" (see runBaseline); the log says how it ended.
    setLine((current) => (current === null ? null : current.replace(/ running$/, " finished")));
    onSettled();
  });
  const start = (call: (token: string) => Promise<BaselineResult>) => {
    if (token === null) return;
    setBusy(true);
    call(token).then(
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
  const { baseline, error, files } = view.baseline;
  return (
    <section className="sheet" aria-labelledby="baseline-heading">
      <h2 id="baseline-heading">Baseline</h2>
      <p className="hint">
        One broad, read-only survey of the repo with no harness loaded, kept under .work/baseline/.
        Compare re-runs the same survey with the repo&apos;s hooks loaded and records what differed.
      </p>
      <ClaudeLine claude={view.claude} />
      {baseline === null ? <p>No baseline preserved.</p> : <BaselineCard record={baseline} />}
      {error !== undefined && <p className="notice notice--error">{error}</p>}
      <BaselineFiles targetId={view.config.id} files={files} />
      <CaptureControls view={view} busy={busy} start={start} />
      {line !== null && <p className="mono">{line}</p>}
      {events.length > 0 && (
        <ol className="list-plain joblog mono">
          {events.map((event, index) => (
            <li key={`${event.at}-${index}`}>{event.message}</li>
          ))}
        </ol>
      )}
      <h3>Compared with the baseline</h3>
      <DeltaLines text={view.summary.baseline} />
    </section>
  );
}
