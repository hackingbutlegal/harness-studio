"use client";

import Link from "next/link";
import { useCallback, useState } from "react";

import type { ComponentView, TargetView } from "@/lib/api/views";
import { api, errorText } from "@/ui/api";
import { DecisionList } from "@/ui/decisions";
import { GenerateTab } from "@/ui/generate-tab";
import { RecordView } from "@/ui/record-view";
import { Skeleton } from "@/ui/skeleton";
import { TABS, tabAfterKey, type Tab } from "@/ui/tabs";
import { titlesFor } from "@/ui/titles";
import { useToken } from "@/ui/token-context";
import { useLoad } from "@/ui/use-load";

function LearnTab({ view, component }: { view: TargetView; component: ComponentView }) {
  const dependencies = titlesFor(view.components, component.dependsOn);
  return (
    <div className="field">
      <p>{component.describe}</p>
      {dependencies.length > 0 && (
        <p>
          Depends on {dependencies.join(", ")}. Its checks are unproven until{" "}
          {dependencies.length === 1 ? "that is" : "those are"} established.
        </p>
      )}
      {component.decisions.length > 0 && (
        <div className="field">
          <h3>Decide before you generate</h3>
          <DecisionList decisions={component.decisions} />
          <p className="hint">
            Next: open Generate and fill the settings; the example there matches these decisions.
          </p>
        </div>
      )}
      {component.missing.length === 0 ? (
        <p>Built: every file it generates is in the studio folder.</p>
      ) : (
        <div className="field">
          <h3>Not built yet</h3>
          <ul>
            {component.missing.map((part) => (
              <li key={part} className="mono">
                {part}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function EvaluateTab({
  view,
  component,
  onChanged,
}: {
  view: TargetView;
  component: ComponentView;
  onChanged: () => void;
}) {
  const { token } = useToken();
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    setRunning(true);
    setError(null);
    try {
      const result = await api.evaluate(token ?? "", view.config.id, component.name);
      if ("refused" in result) setError(`Refused: ${result.reason}`);
      onChanged();
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setRunning(false);
    }
  };
  return (
    <div className="field">
      <div className="actions">
        <button type="button" className="button" onClick={run} disabled={token === null || running}>
          {running ? "Running the live check" : "Run live check"}
        </button>
        <span className="hint">
          Reports what the check observed. A check that cannot observe reports not established.
        </span>
      </div>
      {error !== null && <p className="notice notice--error">{error}</p>}
      {component.resultError !== undefined && (
        <p className="notice notice--error">
          The stored result is invalid: {component.resultError}
        </p>
      )}
      {component.result !== null && component.missing.length > 0 && (
        <p className="notice">
          This result is from an earlier build. Some of the component&apos;s files are missing now,
          so the result is out of date; Learn lists what is missing.
        </p>
      )}
      {component.result === null ? (
        <p>No live check has run yet.</p>
      ) : (
        <RecordView record={component.result} />
      )}
    </div>
  );
}

function EvidenceTab({ view, component }: { view: TargetView; component: ComponentView }) {
  const [open, setOpen] = useState<{ path: string; text: string } | null>(null);
  const paths = component.evidenceFiles;
  const show = async (path: string) => {
    try {
      const file = await api.file(view.config.id, path);
      setOpen({ path, text: file.truncated ? `${file.content}\n[truncated]` : file.content });
    } catch (error) {
      setOpen({ path, text: errorText(error) });
    }
  };
  if (paths.length === 0) {
    return <p>No evidence yet. Run the live check to write it under .work/.</p>;
  }
  return (
    <div className="field">
      <ul className="list-plain">
        {paths.map((path) => (
          <li key={path}>
            <button
              type="button"
              className="button button--quiet mono"
              onClick={() => void show(path)}
            >
              {path}
            </button>
          </li>
        ))}
      </ul>
      {open !== null && (
        <div className="field">
          <h3 className="mono">{open.path}</h3>
          <pre className="file">{open.text}</pre>
        </div>
      )}
    </div>
  );
}

function TabBody({
  tab,
  view,
  component,
  reload,
}: {
  tab: Tab;
  view: TargetView;
  component: ComponentView;
  reload: () => void;
}) {
  if (tab === "Learn") return <LearnTab view={view} component={component} />;
  if (tab === "Generate") {
    return (
      <>
        <p className="hint">
          Prefer a form?{" "}
          <Link href={`/targets/${encodeURIComponent(view.config.id)}/build#${component.name}`}>
            Open Build.
          </Link>
        </p>
        <GenerateTab view={view} component={component} onChanged={reload} />
      </>
    );
  }
  if (tab === "Evaluate")
    return <EvaluateTab view={view} component={component} onChanged={reload} />;
  return <EvidenceTab view={view} component={component} />;
}

function Panel({
  view,
  component,
  reload,
}: {
  view: TargetView;
  component: ComponentView;
  reload: () => void;
}) {
  const [tab, setTab] = useState<Tab>("Learn");
  const moveTo = (next: Tab) => {
    setTab(next);
    document.getElementById(`tab-${next}`)?.focus();
  };
  return (
    <>
      <section className="field hero">
        <Link href={`/targets/${encodeURIComponent(view.config.id)}`} className="crumb">
          {view.config.label}
        </Link>
        <h1>{component.title}</h1>
      </section>
      <div
        className="tabs"
        role="tablist"
        aria-label={`${component.title} sections`}
        onKeyDown={(event) => {
          const next = tabAfterKey(tab, event.key);
          if (next === null) return;
          event.preventDefault();
          moveTo(next);
        }}
      >
        {TABS.map((name) => (
          <button
            key={name}
            type="button"
            role="tab"
            id={`tab-${name}`}
            aria-selected={tab === name}
            aria-controls="tab-panel"
            tabIndex={tab === name ? 0 : -1}
            className="tab"
            onClick={() => setTab(name)}
          >
            {name}
          </button>
        ))}
      </div>
      <section className="sheet" role="tabpanel" id="tab-panel" aria-labelledby={`tab-${tab}`}>
        <TabBody tab={tab} view={view} component={component} reload={reload} />
      </section>
    </>
  );
}

/** One component of one target, with Learn, Generate, Evaluate and Evidence tabs. */
export function ComponentPanel({ targetId, name }: { targetId: string; name: string }) {
  const fetchView = useCallback(() => api.target(targetId), [targetId]);
  const [view, reload] = useLoad(fetchView);
  if (view.status === "loading") return <Skeleton label="Loading component" />;
  if (view.status === "error") {
    return (
      <p className="notice notice--error">
        Could not load target {targetId}: {view.message} <Link href="/">Back to targets</Link>
      </p>
    );
  }
  const component = view.data.components.find((c) => c.name === name);
  if (component === undefined) {
    return (
      <p className="notice notice--error">
        Target {targetId} has no component named {name}.{" "}
        <Link href={`/targets/${encodeURIComponent(targetId)}`}>Back to {targetId}</Link>
      </p>
    );
  }
  return <Panel view={view.data} component={component} reload={reload} />;
}
