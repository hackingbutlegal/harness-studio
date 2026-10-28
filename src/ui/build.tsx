"use client";

import Link from "next/link";
import { useCallback, useState } from "react";

import type { BuildPlanResult } from "@/lib/api/handlers";
import type { BuildComponentView, BuildView } from "@/lib/build/view";
import type { TargetConfig } from "@/lib/config/target-config";
import { api, errorText } from "@/ui/api";
import { needsSettings, withProposals } from "@/ui/build-proposals";
import { DecisionList } from "@/ui/decisions";
import { messageErrors, type JsonSchema } from "@/ui/schema-form";
import { SchemaForm } from "@/ui/schema-form-fields";
import { diffLineKind, hasSavedSettings, parseSettingsText, withSettings } from "@/ui/settings";
import { useToken } from "@/ui/token-context";
import { useLoad, type Loaded } from "@/ui/use-load";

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

function SettingsEditor({
  row,
  config,
  onSaved,
}: {
  row: BuildComponentView;
  config: TargetConfig;
  onSaved: () => void;
}) {
  const { token } = useToken();
  const name = row.recommendation.component;
  const saved = row.saved ?? undefined;
  const [value, setValue] = useState<unknown>(() =>
    hasSavedSettings(saved) ? saved : row.proposal.settings,
  );
  const [asJson, setAsJson] = useState(false);
  const [text, setText] = useState("");
  const [state, setState] = useState<SaveState>(NO_SAVE_STATE);
  const sources = hasSavedSettings(saved) ? {} : row.proposal.sources;
  const toggleJson = () => {
    if (!asJson) {
      setText(value === undefined ? "" : JSON.stringify(cleaned(value), null, 2));
      return setAsJson(true);
    }
    const parsed = parseSettingsText(text);
    if (!parsed.ok) return setState({ ...NO_SAVE_STATE, message: parsed.message });
    setValue(parsed.value);
    setState(NO_SAVE_STATE);
    setAsJson(false);
  };
  const save = async () => {
    const parsed = asJson ? parseSettingsText(text) : { ok: true as const, value: cleaned(value) };
    if (!parsed.ok) return setState({ ...NO_SAVE_STATE, message: parsed.message });
    try {
      const result = await api.confirm(token ?? "", withSettings(config, name, parsed.value), true);
      if ("refused" in result) return setState({ ...NO_SAVE_STATE, message: result.reason });
      setState({ ...NO_SAVE_STATE, note: ["Settings saved.", ...result.notes].join(" ") });
      onSaved();
    } catch (caught) {
      const message = errorText(caught);
      const errors = messageErrors(message, name);
      const shown = Object.keys(errors).length > 0 ? "Fix the marked fields." : message;
      setState({ errors, message: shown, note: null });
    }
  };
  return (
    <div className="field">
      {asJson ? (
        <textarea
          className="textarea"
          aria-label={`${row.recommendation.title} settings as JSON`}
          value={text}
          onChange={(event) => setText(event.target.value)}
          spellCheck={false}
        />
      ) : (
        <SchemaForm
          schema={row.schema as JsonSchema}
          value={value}
          sources={sources}
          errors={state.errors}
          onChange={setValue}
        />
      )}
      {state.message !== null && <p className="notice notice--error">{state.message}</p>}
      <div className="actions">
        <button type="button" className="button" onClick={save} disabled={token === null}>
          Save settings
        </button>
        <button type="button" className="button button--quiet" onClick={toggleJson}>
          {asJson ? "Back to the form" : "Edit as JSON"}
        </button>
        {state.note !== null && <span className="hint">{state.note}</span>}
        {token === null && <span className="hint">Paste the token at the top to save.</span>}
      </div>
    </div>
  );
}

function RowBody({
  row,
  config,
  onSaved,
}: {
  row: BuildComponentView;
  config: TargetConfig;
  onSaved: () => void;
}) {
  return (
    <div className="build-row__body">
      <DecisionList decisions={row.decisions} compact />
      {row.schema === null ? (
        <p className="hint">This component has no settings to fill in.</p>
      ) : (
        <SettingsEditor row={row} config={config} onSaved={onSaved} />
      )}
      {row.missing.length > 0 && (
        <p className="hint">Files not yet in the repo: {row.missing.join(", ")}</p>
      )}
    </div>
  );
}

function BuildRow({
  row,
  index,
  config,
  checked,
  onCheck,
  onSaved,
}: {
  row: BuildComponentView;
  index: number;
  config: TargetConfig;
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
      {open && <RowBody row={row} config={config} onSaved={onSaved} />}
    </li>
  );
}

function PlanReview({
  targetId,
  plan,
  titles,
  onWritten,
}: {
  targetId: string;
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
      {changed.length === 0 && <p>Nothing to change: the repo already matches.</p>}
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
  onUseProposals,
  onPreview,
}: {
  pending: number;
  ordered: number;
  onUseProposals: () => void;
  onPreview: () => void;
}) {
  const { token } = useToken();
  const plural = (n: number) => (n === 1 ? "component" : "components");
  return (
    <div className="actions build-bar">
      {pending > 0 && (
        <button type="button" className="button" onClick={onUseProposals} disabled={token === null}>
          Use the proposed settings for {pending} {plural(pending)}
        </button>
      )}
      <button
        type="button"
        className="button"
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

type Reload = { reloadView: () => void; reloadTarget: () => void };

function useBuildActions(view: BuildView, config: TargetConfig, reload: Reload) {
  const { token } = useToken();
  const [plan, setPlan] = useState<Plan | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const reset = () => {
    setNote(null);
    setPlan(null);
  };
  const useProposals = async (chosen: ReadonlySet<string>) => {
    reset();
    const { config: proposed, applied } = withProposals(config, view.components, chosen);
    try {
      const result = await api.confirm(token ?? "", proposed, true);
      if ("refused" in result) return setNote(`Refused: ${result.reason}`);
      setNote(`Saved the proposed settings for ${applied.join(", ")}.`);
      reload.reloadView();
      reload.reloadTarget();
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

function BuildBody({
  view,
  config,
  reloadView,
  reloadTarget,
}: { view: BuildView; config: TargetConfig } & Reload) {
  const [selected, setSelected] = useState<Set<string> | null>(null);
  const actions = useBuildActions(view, config, { reloadView, reloadTarget });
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
    reloadTarget();
  };
  return (
    <>
      <section className="field">
        <h1>Build the harness for {view.label}</h1>
        <p>{view.task}</p>
        <p className="hint">Detected: {view.facts}</p>
      </section>
      <section className="sheet" aria-labelledby="build-heading">
        <h2 id="build-heading">Components</h2>
        <ol className="build-rows">
          {rows.map((row, index) => (
            <BuildRow
              key={row.recommendation.component}
              row={row}
              index={index}
              config={config}
              checked={chosen.has(row.recommendation.component)}
              onCheck={(next) => toggle(row.recommendation.component, next)}
              onSaved={onSaved}
            />
          ))}
        </ol>
        <BuildBar
          pending={pending.length}
          ordered={ordered.length}
          onUseProposals={() => void actions.useProposals(chosen)}
          onPreview={() => void actions.preview(ordered)}
        />
        {actions.note !== null && <p className="notice">{actions.note}</p>}
      </section>
      {actions.plan !== null && (
        <PlanReview
          targetId={view.targetId}
          plan={actions.plan}
          titles={titles}
          onWritten={reloadView}
        />
      )}
    </>
  );
}

function messageOf(...loads: Loaded<unknown>[]): string | null {
  for (const load of loads) if (load.status === "error") return load.message;
  return null;
}

/** The guided build page: pick components, fill in settings, preview every diff, write them. */
export function BuildPage({ targetId }: { targetId: string }) {
  const fetchView = useCallback(() => api.buildView(targetId), [targetId]);
  const fetchTarget = useCallback(() => api.target(targetId), [targetId]);
  const [view, reloadView] = useLoad(fetchView);
  const [target, reloadTarget] = useLoad(fetchTarget);
  const failure = messageOf(view, target);
  if (failure !== null) {
    return (
      <p className="notice notice--error">
        Could not load the Build page for {targetId}: {failure}{" "}
        <Link href="/">Back to targets</Link>
      </p>
    );
  }
  if (view.status !== "ready" || target.status !== "ready") {
    return <p className="hint">Loading the build plan</p>;
  }
  return (
    <BuildBody
      view={view.data}
      config={target.data.config}
      reloadView={reloadView}
      reloadTarget={reloadTarget}
    />
  );
}
