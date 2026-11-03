"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import type { BuildPlanResult } from "@/lib/api/handlers";
import type { BuildComponentView, BuildView } from "@/lib/build/view";
import { agentProposal } from "@/lib/components/proposal";
import { studioPathFor } from "@/lib/config/studio";
import type { Proposal } from "@/lib/components/types";
import type { EnvelopeNotes } from "@/lib/settings-proposal/envelope";
import { buildAccent, buttonClass } from "@/ui/accent";
import { api, errorText } from "@/ui/api";
import { needsSettings, withProposals } from "@/ui/build-proposals";
import { DecisionList } from "@/ui/decisions";
import { messageErrors, type JsonSchema } from "@/ui/schema-form";
import { SchemaForm } from "@/ui/schema-form-fields";
import { Skeleton } from "@/ui/skeleton";
import { hasSavedSettings, withSettings } from "@/lib/config/component-settings";
import { diffLineKind, parsePastedSettings } from "@/ui/settings";
import { proposalText } from "@/ui/proposal-text";
import { ProposalActions, ProposalRecordBlock } from "@/ui/settings-proposal";
import { useToken } from "@/ui/token-context";
import { useLoad } from "@/ui/use-load";

type Plan = Exclude<BuildPlanResult, { refused: string }>;

function chipOf(row: BuildComponentView): string {
  if (row.recommendation.built) return "built";
  return hasSavedSettings(row.saved ?? undefined) ? "settings saved" : "needs settings";
}

/** Drops keys left undefined by the form, so blank optional fields are not saved. */
function cleaned(value: unknown): unknown {
  return value === undefined ? undefined : (JSON.parse(JSON.stringify(value)) as unknown);
}

function DiffBlock({ path, diff }: { path: string; diff: string }) {
  return (
    <div className="field">
      <h4 className="mono">{path}</h4>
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

type SaveState = { errors: Record<string, string>; message: string | null; note: string | null };

const NO_SAVE_STATE: SaveState = { errors: {}, message: null, note: null };

type EditorArgs = {
  row: BuildComponentView;
  targetId: string;
  repoPath: string;
  onSaved: () => void;
};

/** Initial form value: saved settings, else Claude's last proposal, else the app's example. */
function initialValue(row: BuildComponentView): { value: unknown; sources: Proposal["sources"] } {
  const saved = row.saved ?? undefined;
  if (hasSavedSettings(saved)) return { value: saved, sources: {} };
  const agent = row.agentProposal;
  if (agent !== null && agent.settings !== null) {
    return { value: agent.settings, sources: agent.sources };
  }
  return { value: row.proposal.settings, sources: row.proposal.sources };
}

function useSettingsEditor({ row, targetId, onSaved }: Omit<EditorArgs, "repoPath">) {
  const { token } = useToken();
  const name = row.recommendation.component;
  const [initial] = useState(() => initialValue(row));
  const [value, setValue] = useState<unknown>(initial.value);
  const [sources, setSources] = useState(initial.sources);
  const [asJson, setAsJson] = useState(false);
  const [text, setText] = useState("");
  const [notes, setNotes] = useState<EnvelopeNotes | null>(null);
  const [state, setState] = useState<SaveState>(NO_SAVE_STATE);
  const [appliedJob, setAppliedJob] = useState(row.agentProposal?.job_id ?? null);
  const record = row.agentProposal;
  useEffect(() => {
    if (record === null || record.job_id === appliedJob) return;
    setAppliedJob(record.job_id);
    setValue(record.settings ?? undefined);
    setSources(record.sources);
    setText(proposalText(record));
    const failed = Object.keys(record.errors).length > 0;
    setState({
      errors: record.errors,
      message: failed ? "Fix the marked fields." : null,
      note: null,
    });
  }, [record, appliedJob]);
  const parsed = () => {
    if (!asJson) return { ok: true as const, value: cleaned(value), notes: null };
    const result = parsePastedSettings(text);
    if (result.ok) setNotes(result.notes);
    return result;
  };
  const toggleJson = () => {
    if (!asJson) {
      setText(value === undefined ? "" : JSON.stringify(cleaned(value), null, 2));
      return setAsJson(true);
    }
    const result = parsed();
    if (!result.ok) return setState({ ...NO_SAVE_STATE, message: result.message });
    setValue(result.value);
    if (result.notes !== null) setSources(agentProposal(result.value).sources);
    setState(NO_SAVE_STATE);
    setAsJson(false);
  };
  const save = async () => {
    const result = parsed();
    if (!result.ok) return setState({ ...NO_SAVE_STATE, message: result.message });
    try {
      const { config } = await api.target(targetId);
      const saved = await api.confirm(token ?? "", withSettings(config, name, result.value), true);
      if ("refused" in saved) return setState({ ...NO_SAVE_STATE, message: saved.reason });
      setState({ ...NO_SAVE_STATE, note: ["Settings saved.", ...saved.notes].join(" ") });
      onSaved();
    } catch (caught) {
      const message = errorText(caught);
      const errors = messageErrors(message, name);
      const shown = Object.keys(errors).length > 0 ? "Fix the marked fields." : message;
      setState({ errors, message: shown, note: null });
    }
  };
  return { token, value, setValue, sources, asJson, text, setText, notes, state, toggleJson, save };
}

function SettingsEditor(args: EditorArgs) {
  const { row } = args;
  const editor = useSettingsEditor(args);
  const title = row.recommendation.title;
  return (
    <div className="field">
      {editor.asJson ? (
        <textarea
          className="textarea"
          aria-label={`${title} settings as JSON`}
          value={editor.text}
          onChange={(event) => editor.setText(event.target.value)}
          spellCheck={false}
          placeholder="You can paste Claude's whole reply here, fences included."
        />
      ) : (
        <SchemaForm
          schema={row.schema as JsonSchema}
          value={editor.value}
          sources={editor.sources}
          errors={editor.state.errors}
          onChange={editor.setValue}
        />
      )}
      {editor.state.message !== null && (
        <p className="notice notice--error">{editor.state.message}</p>
      )}
      <div className="actions">
        <button
          type="button"
          className="button button--quiet"
          onClick={editor.save}
          disabled={editor.token === null}
        >
          Save settings
        </button>
        <button type="button" className="button button--quiet" onClick={editor.toggleJson}>
          {editor.asJson ? "Back to the form" : "Edit as JSON"}
        </button>
        {editor.state.note !== null && <span className="hint">{editor.state.note}</span>}
        {editor.token === null && <span className="hint">Paste the token at the top to save.</span>}
      </div>
      <ProposalActions
        targetId={args.targetId}
        component={row.recommendation.component}
        repoPath={args.repoPath}
        onSettled={args.onSaved}
      />
      <ProposalRecordBlock
        record={row.agentProposal}
        error={row.agentProposalError}
        notes={editor.notes}
      />
    </div>
  );
}

function RowBody({
  row,
  targetId,
  repoPath,
  onSaved,
}: {
  row: BuildComponentView;
  targetId: string;
  repoPath: string;
  onSaved: () => void;
}) {
  return (
    <div className="build-row__body">
      {row.decisions.length > 0 && (
        <div className="field">
          <p className="eyebrow">What these settings decide</p>
          <DecisionList decisions={row.decisions} compact />
        </div>
      )}
      {row.schema === null ? (
        <p className="hint">This component has no settings to fill in.</p>
      ) : (
        <SettingsEditor row={row} targetId={targetId} repoPath={repoPath} onSaved={onSaved} />
      )}
      {row.missing.length > 0 && (
        <p className="hint">Files not yet in the studio folder: {row.missing.join(", ")}</p>
      )}
    </div>
  );
}

function BuildRow({
  row,
  index,
  targetId,
  repoPath,
  checked,
  onCheck,
  onSaved,
}: {
  row: BuildComponentView;
  index: number;
  targetId: string;
  repoPath: string;
  checked: boolean;
  onCheck: (next: boolean) => void;
  onSaved: () => void;
}) {
  const { component, title, gives, because } = row.recommendation;
  const [open, setOpen] = useState(
    () => typeof window !== "undefined" && window.location.hash === `#${component}`,
  );
  return (
    <li id={component} className="build-row">
      <div className="build-row__head">
        <input
          type="checkbox"
          checked={checked}
          aria-label={`Include ${title}`}
          onChange={(event) => onCheck(event.target.checked)}
        />
        <span className="build-row__number">{index + 1}.</span>
        <div className="build-row__summary">
          <strong>{title}</strong>
          <p>{gives}</p>
          <p className="hint">{because}</p>
        </div>
        <span className="chip">{chipOf(row)}</span>
        <button
          type="button"
          className="button button--quiet"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? "Close" : "Open"}
        </button>
      </div>
      {open && <RowBody row={row} targetId={targetId} repoPath={repoPath} onSaved={onSaved} />}
    </li>
  );
}

function PlanReview({
  targetId,
  studioPath,
  plan,
  titles,
  onWritten,
}: {
  targetId: string;
  studioPath: string;
  plan: Plan;
  titles: Record<string, string>;
  onWritten: () => void;
}) {
  const { token } = useToken();
  const [result, setResult] = useState<string[] | null>(null);
  const changed = Object.keys(plan.diffs);
  const groups = plan.components.filter((group) => group.paths.some((p) => p in plan.diffs));
  const write = async () => {
    try {
      const applied = await api.buildApply(token ?? "", targetId, plan.id);
      setResult("refused" in applied ? [`Refused: ${applied.reason}`] : applied.applied);
      onWritten();
    } catch (error) {
      setResult([errorText(error)]);
    }
  };
  const shown = new Set<string>();
  return (
    <section className="sheet" aria-label="Preview">
      <h2>Preview</h2>
      {changed.length === 0 && <p>Nothing to change: the studio folder already matches.</p>}
      {groups.map((group) => (
        <div key={group.component} className="field">
          <h3>{titles[group.component] ?? group.component}</h3>
          {group.paths
            .filter((path) => path in plan.diffs)
            .map((path) => {
              const again = shown.has(path);
              shown.add(path);
              return again ? (
                <p key={path} className="hint mono">
                  {path} (also changed above; the diff shows the combined result)
                </p>
              ) : (
                <DiffBlock key={path} path={path} diff={plan.diffs[path] ?? ""} />
              );
            })}
        </div>
      ))}
      {plan.unchanged.length > 0 && <p className="hint">Unchanged: {plan.unchanged.join(", ")}</p>}
      {changed.length > 0 && result === null && (
        <div className="actions">
          <button type="button" className="button" onClick={write} disabled={token === null}>
            Write {changed.length} {changed.length === 1 ? "file" : "files"} across {groups.length}{" "}
            {groups.length === 1 ? "component" : "components"}
          </button>
          <span className="hint">
            Refused without writing if any file changed since this preview.
          </span>
        </div>
      )}
      {result !== null && (
        <div className="field">
          <p className="hint">
            Paths are relative to <code className="mono">{studioPath}</code>; the repo is unchanged.
          </p>
          <ul className="list-plain mono">
            {result.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <Link href={`/targets/${encodeURIComponent(targetId)}`}>Open the dashboard</Link>
        </div>
      )}
    </section>
  );
}

function initialSelection(rows: readonly BuildComponentView[]): Set<string> {
  return new Set(
    rows
      .filter((row) => row.recommendation.include !== "no")
      .map((r) => r.recommendation.component),
  );
}

function BuildBar({
  pending,
  ordered,
  previewed,
  onUseProposals,
  onPreview,
}: {
  pending: number;
  ordered: number;
  previewed: boolean;
  onUseProposals: () => void;
  onPreview: () => void;
}) {
  const { token } = useToken();
  const accent = buildAccent(pending, previewed);
  const plural = (n: number) => (n === 1 ? "component" : "components");
  return (
    <div className="actions build-bar">
      {pending > 0 && (
        <button
          type="button"
          className={buttonClass(accent === "proposals")}
          onClick={onUseProposals}
          disabled={token === null}
        >
          Use the proposed settings for {pending} {plural(pending)}
        </button>
      )}
      <button
        type="button"
        className={buttonClass(accent === "preview")}
        onClick={onPreview}
        disabled={token === null || ordered === 0 || pending > 0}
      >
        Preview {ordered} {plural(ordered)}
      </button>
      <span className="hint">
        {pending > 0
          ? "Save settings for every checked component first; the proposals are a starting point you can edit per row."
          : "Nothing is written until you approve the diffs."}
      </span>
    </div>
  );
}

function useBuildActions(view: BuildView, reloadView: () => void) {
  const { token } = useToken();
  const [plan, setPlan] = useState<Plan | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const reset = () => {
    setNote(null);
    setPlan(null);
  };
  const useProposals = async (chosen: ReadonlySet<string>) => {
    reset();
    try {
      const { config } = await api.target(view.targetId);
      const { config: proposed, applied } = withProposals(config, view.components, chosen);
      const result = await api.confirm(token ?? "", proposed, true);
      if ("refused" in result) return setNote(`Refused: ${result.reason}`);
      setNote(`Saved the proposed settings for ${applied.join(", ")}.`);
      reloadView();
    } catch (error) {
      setNote(errorText(error));
    }
  };
  const preview = async (ordered: string[]) => {
    reset();
    try {
      const result = await api.buildPlan(token ?? "", view.targetId, ordered);
      if ("refused" in result) setNote(`Refused: ${result.reason}`);
      else setPlan(result);
    } catch (error) {
      setNote(errorText(error));
    }
  };
  return { plan, note, useProposals, preview, clearPlan: () => setPlan(null) };
}

function useScrollToHash(view: BuildView) {
  useEffect(() => {
    const component = window.location.hash.slice(1);
    if (component === "") return;
    document.getElementById(component)?.scrollIntoView();
  }, [view]);
}

function BuildBody({ view, reloadView }: { view: BuildView; reloadView: () => void }) {
  const [selected, setSelected] = useState<Set<string> | null>(null);
  const actions = useBuildActions(view, reloadView);
  useScrollToHash(view);
  const rows = view.components;
  const chosen = selected ?? initialSelection(rows);
  const ordered = rows.map((r) => r.recommendation.component).filter((c) => chosen.has(c));
  const pending = rows.filter((r) => chosen.has(r.recommendation.component) && needsSettings(r));
  const titles = Object.fromEntries(
    rows.map((r) => [r.recommendation.component, r.recommendation.title]),
  );
  const toggle = (component: string, next: boolean) => {
    const copy = new Set(chosen);
    if (next) copy.add(component);
    else copy.delete(component);
    setSelected(copy);
    actions.clearPlan();
  };
  const onSaved = () => {
    actions.clearPlan();
    reloadView();
  };
  return (
    <>
      <section className="field hero">
        <h1>Build the harness for {view.label}</h1>
        <p className="hint">
          Files are written to <code className="mono">{studioPathFor(view.repoPath)}</code>; the
          repo is never changed.
        </p>
        <p>{view.task}</p>
        <p className="hint">Detected: {view.facts}</p>
        <p className="hint">
          Prefer one run?{" "}
          <Link href={`/targets/${encodeURIComponent(view.targetId)}/auto`}>
            Build the harness with Claude
          </Link>{" "}
          proposes, saves and writes every component with a live log.
        </p>
      </section>
      <section className="sheet" aria-labelledby="build-heading">
        <h2 id="build-heading">Components</h2>
        <ol className="build-rows">
          {rows.map((row, index) => (
            <BuildRow
              key={row.recommendation.component}
              row={row}
              index={index}
              targetId={view.targetId}
              repoPath={view.repoPath}
              checked={chosen.has(row.recommendation.component)}
              onCheck={(next) => toggle(row.recommendation.component, next)}
              onSaved={onSaved}
            />
          ))}
        </ol>
        <BuildBar
          pending={pending.length}
          ordered={ordered.length}
          previewed={actions.plan !== null}
          onUseProposals={() => void actions.useProposals(chosen)}
          onPreview={() => void actions.preview(ordered)}
        />
        {actions.note !== null && <p className="notice">{actions.note}</p>}
      </section>
      {actions.plan !== null && (
        <PlanReview
          targetId={view.targetId}
          studioPath={studioPathFor(view.repoPath)}
          plan={actions.plan}
          titles={titles}
          onWritten={reloadView}
        />
      )}
    </>
  );
}

/** The guided build page: pick components, fill in settings, preview every diff, write them. */
export function BuildPage({ targetId }: { targetId: string }) {
  const fetchView = useCallback(() => api.buildView(targetId), [targetId]);
  const [view, reloadView] = useLoad(fetchView);
  if (view.status === "error") {
    return (
      <p className="notice notice--error">
        Could not load the Build page for {targetId}: {view.message}{" "}
        <Link href="/">Back to targets</Link>
      </p>
    );
  }
  if (view.status !== "ready") {
    return <Skeleton label="Loading the build plan" rows={4} />;
  }
  return <BuildBody view={view.data} reloadView={reloadView} />;
}
