"use client";

import { useState } from "react";

import type { ComponentView, TargetView } from "@/lib/api/views";
import type { PlanResult } from "@/lib/api/handlers";
import { api, errorText } from "@/ui/api";
import {
  diffLineKind,
  editorText,
  hasSavedSettings,
  parseSettingsText,
  settingsOf,
  startsFromExample,
  withSettings,
} from "@/ui/settings";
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
  onEdited,
}: {
  view: TargetView;
  component: ComponentView;
  onSaved: () => void;
  onEdited: () => void;
}) {
  const { token } = useToken();
  const saved = settingsOf(view.config, component.name);
  const example = component.proposal.settings;
  const [text, setText] = useState(() => editorText(saved, example));
  const [fromExample, setFromExample] = useState(() => startsFromExample(saved, example));
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setNote(null);
    onEdited();
    const parsed = parseSettingsText(text);
    if (!parsed.ok) return setError(parsed.message);
    try {
      const result = await api.confirm(
        token ?? "",
        withSettings(view.config, component.name, parsed.value),
        true,
      );
      if ("refused" in result) return setError(result.reason);
      setError(null);
      setFromExample(false);
      setNote(["Settings saved. Preview changes again before writing.", ...result.notes].join(" "));
      onSaved();
    } catch (caught) {
      setError(errorText(caught));
    }
  };
  const reset = () => {
    setText(editorText(undefined, example));
    setFromExample(example !== undefined);
    setError(null);
    setNote(null);
    onEdited();
  };
  return (
    <div className="field">
      <label htmlFor="settings">
        {component.name === "local-validation" ? "Readiness probes" : "Settings"}
      </label>
      {fromExample && (
        <p className="hint">This is an example for this repo. Edit it, then Save settings.</p>
      )}
      <textarea
        id="settings"
        className="textarea"
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          setFromExample(false);
          onEdited();
        }}
        spellCheck={false}
        placeholder="No settings saved yet and this component has no example."
        aria-invalid={error !== null}
      />
      {error !== null && <p className="notice notice--error">{error}</p>}
      <div className="actions">
        <button
          type="button"
          className="button button--quiet"
          onClick={save}
          disabled={token === null}
        >
          Save settings
        </button>
        {example !== undefined && (
          <button type="button" className="button button--quiet" onClick={reset}>
            Reset to example
          </button>
        )}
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
  const hasSettings = hasSavedSettings(settingsOf(view.config, component.name));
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
          setNote(null);
          onChanged();
        }}
        onEdited={() => setNote(null)}
      />
      <div className="actions">
        <button
          type="button"
          className="button"
          onClick={preview}
          disabled={token === null || !hasSettings}
        >
          Preview changes
        </button>
        <span className="hint">
          {hasSettings
            ? "Shows a diff of every file. Nothing is written until you approve."
            : "Save settings first."}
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
