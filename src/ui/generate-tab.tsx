"use client";

import { useEffect, useState } from "react";

import type { ComponentView, TargetView } from "@/lib/api/views";
import type { PlanResult } from "@/lib/api/handlers";
import { buttonClass } from "@/ui/accent";
import { api, errorText } from "@/ui/api";
import type { EnvelopeNotes } from "@/lib/settings-proposal/envelope";
import { proposalStatus, proposalText } from "@/ui/proposal-text";
import { hasSavedSettings, settingsOf, withSettings } from "@/lib/config/component-settings";
import { diffLineKind, editorText, parsePastedSettings, startsFromExample } from "@/ui/settings";
import { ProposalActions, ProposalRecordBlock } from "@/ui/settings-proposal";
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

type EditorProps = {
  view: TargetView;
  component: ComponentView;
  onSaved: () => void;
  onEdited: () => void;
};

function useGenerateEditor({ view, component, onSaved, onEdited }: EditorProps) {
  const { token } = useToken();
  const saved = settingsOf(view.config, component.name);
  const example = component.proposal.settings;
  const [text, setText] = useState(() => editorText(saved, example));
  const [fromExample, setFromExample] = useState(() => startsFromExample(saved, example));
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notes, setNotes] = useState<EnvelopeNotes | null>(null);
  const record = component.agentProposal;
  const [appliedJob, setAppliedJob] = useState(record?.job_id ?? null);
  useEffect(() => {
    if (record === null || record.job_id === appliedJob) return;
    setAppliedJob(record.job_id);
    setText(proposalText(record));
    setFromExample(false);
    setError(Object.keys(record.errors).length > 0 ? proposalStatus(record) : null);
  }, [record, appliedJob]);
  const save = async () => {
    setNote(null);
    onEdited();
    const parsed = parsePastedSettings(text);
    if (!parsed.ok) return setError(parsed.message);
    setNotes(parsed.notes);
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
  const edit = (next: string) => {
    setText(next);
    setFromExample(false);
    onEdited();
  };
  return { token, text, edit, fromExample, note, error, notes, example, save, reset };
}

function SettingsEditor(props: EditorProps) {
  const { view, component } = props;
  const editor = useGenerateEditor(props);
  return (
    <div className="field">
      <label htmlFor="settings">
        {component.name === "local-validation" ? "Readiness probes" : "Settings"}
      </label>
      {editor.fromExample && (
        <p className="hint">This is an example for this repo. Edit it, then Save settings.</p>
      )}
      <textarea
        id="settings"
        className="textarea"
        value={editor.text}
        onChange={(event) => editor.edit(event.target.value)}
        spellCheck={false}
        placeholder="No settings saved yet. You can paste Claude's whole reply here, fences included."
        aria-invalid={editor.error !== null}
      />
      {editor.error !== null && <p className="notice notice--error">{editor.error}</p>}
      <div className="actions">
        <button
          type="button"
          className="button button--quiet"
          onClick={editor.save}
          disabled={editor.token === null}
        >
          Save settings
        </button>
        {editor.example !== undefined && (
          <button type="button" className="button button--quiet" onClick={editor.reset}>
            Reset to example
          </button>
        )}
        {editor.note !== null && <span className="hint">{editor.note}</span>}
      </div>
      <ProposalActions
        targetId={view.config.id}
        component={component.name}
        repoPath={view.config.repoPath}
        onSettled={props.onSaved}
      />
      <ProposalRecordBlock
        record={component.agentProposal}
        error={component.agentProposalError}
        notes={editor.notes}
      />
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
        <p>Nothing to change: the studio folder already matches.</p>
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
          className={buttonClass(plan === null)}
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
