"use client";

import { useState } from "react";

import type { ComponentView, TargetView } from "@/lib/api/views";
import type { PlanResult } from "@/lib/api/handlers";
import { api, errorText } from "@/ui/api";
import { diffLineKind, settingsOf, withSettings } from "@/ui/settings";
import { useToken } from "@/ui/token-context";

type Plan = Exclude<PlanResult, { refused: string }>;

function DiffBlock({ path, diff }: { path: string; diff: string }) {
  return (
    <div className="field">
      <h3 className="mono">{path}</h3>
      <pre className="diff" aria-label={`Changes to ${path}`}>
        {diff.split("\n").map((line, index) => (
          <span key={index} className={`diff__line diff__line--${diffLineKind(line)}`}>
            {line === "" ? " " : line}
          </span>
        ))}
      </pre>
    </div>
  );
}

function SettingsEditor({
  view,
  component,
  onSaved,
}: {
  view: TargetView;
  component: ComponentView;
  onSaved: () => void;
}) {
  const { token } = useToken();
  const current = settingsOf(view.config, component.name);
  const [text, setText] = useState(current === undefined ? "" : JSON.stringify(current, null, 2));
  const [note, setNote] = useState<string | null>(null);
  const save = async () => {
    setNote(null);
    try {
      const value = text.trim() === "" ? undefined : (JSON.parse(text) as unknown);
      const result = await api.confirm(
        token ?? "",
        withSettings(view.config, component.name, value),
      );
      if ("refused" in result) {
        setNote(`Refused: ${result.reason}`);
        return;
      }
      setNote(["Settings saved. Preview changes again before writing.", ...result.notes].join(" "));
      onSaved();
    } catch (error) {
      setNote(errorText(error));
    }
  };
  const isReadiness = component.name === "local-validation";
  return (
    <div className="field">
      <label htmlFor="settings">{isReadiness ? "Readiness probes" : "Settings"}</label>
      <textarea
        id="settings"
        className="textarea"
        value={text}
        onChange={(event) => setText(event.target.value)}
        spellCheck={false}
        placeholder="No settings saved yet. Preview changes to see an example."
      />
      <div className="actions">
        <button
          type="button"
          className="button button--quiet"
          onClick={save}
          disabled={token === null}
        >
          Save settings
        </button>
        {note !== null && <span className="hint">{note}</span>}
      </div>
    </div>
  );
}

function PlanReview({
  targetId,
  plan,
  onApplied,
}: {
  targetId: string;
  plan: Plan;
  onApplied: (message: string) => void;
}) {
  const { token } = useToken();
  const paths = Object.keys(plan.diffs);
  const apply = async () => {
    try {
      const result = await api.apply(token ?? "", targetId, plan.id);
      onApplied(
        "refused" in result
          ? `Refused: ${result.reason}`
          : `Wrote ${result.applied.join(", ") || "nothing"}.`,
      );
    } catch (error) {
      onApplied(errorText(error));
    }
  };
  return (
    <div className="field">
      {paths.length === 0 ? (
        <p>Nothing to change: the repo already matches.</p>
      ) : (
        paths.map((path) => <DiffBlock key={path} path={path} diff={plan.diffs[path] ?? ""} />)
      )}
      {plan.unchanged.length > 0 && <p className="hint">Unchanged: {plan.unchanged.join(", ")}</p>}
      {paths.length > 0 && (
        <div className="actions">
          <button type="button" className="button" onClick={apply} disabled={token === null}>
            Write {paths.length === 1 ? "1 file" : `${paths.length} files`}
          </button>
          <span className="hint">
            Refused without writing if any file changed since this preview.
          </span>
        </div>
      )}
    </div>
  );
}

/** Edit the component's settings, preview the file changes as diffs, then write them. */
export function GenerateTab({
  view,
  component,
  onChanged,
}: {
  view: TargetView;
  component: ComponentView;
  onChanged: () => void;
}) {
  const { token } = useToken();
  const [plan, setPlan] = useState<Plan | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const preview = async () => {
    setNote(null);
    setPlan(null);
    try {
      const result = await api.plan(token ?? "", view.config.id, component.name);
      if ("refused" in result) setNote(`Refused: ${result.reason}`);
      else setPlan(result);
    } catch (error) {
      setNote(errorText(error));
    }
  };
  return (
    <div className="field">
      <SettingsEditor
        view={view}
        component={component}
        onSaved={() => {
          setPlan(null);
          onChanged();
        }}
      />
      <div className="actions">
        <button type="button" className="button" onClick={preview} disabled={token === null}>
          Preview changes
        </button>
        <span className="hint">
          Shows a diff of every file. Nothing is written until you approve.
        </span>
      </div>
      {note !== null && <pre className="file">{note}</pre>}
      {plan !== null && (
        <PlanReview
          targetId={view.config.id}
          plan={plan}
          onApplied={(message) => {
            setPlan(null);
            setNote(message);
            onChanged();
          }}
        />
      )}
    </div>
  );
}
