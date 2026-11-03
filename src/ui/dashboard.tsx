"use client";

import Link from "next/link";
import { useCallback, useState } from "react";

import type { EvaluateAllResult, TargetView } from "@/lib/api/views";
import { COMPONENT_STATES } from "@/lib/evidence/states";
import type { Summary, SummaryRow } from "@/lib/report/summary";
import { buttonClass } from "@/ui/accent";
import { api, errorText } from "@/ui/api";
import { BaselineSheet } from "@/ui/baseline";
import { CodeGraphControls, CodeGraphMeta } from "@/ui/code-graph";
import { LabControls } from "@/ui/lab";
import { shortGap } from "@/ui/gap-text";
import { nextAction, unresolvedComponents } from "@/ui/next-action";
import { shortTime } from "@/ui/settings";
import { Skeleton } from "@/ui/skeleton";
import { StateMark, stateLabel } from "@/ui/state-mark";
import { StudioUsageSheet } from "@/ui/studio-usage";
import { titlesFor } from "@/ui/titles";
import { useToken } from "@/ui/token-context";
import { useLoad } from "@/ui/use-load";

const RUNTIME_LABELS: Record<string, string> = {
  compose: "Docker Compose",
  "no-runtime": "No managed runtime",
};

function buildHref(targetId: string, component?: string): string {
  const base = `/targets/${encodeURIComponent(targetId)}/build`;
  return component === undefined ? base : `${base}#${component}`;
}

function BuildPrompt({ view }: { view: TargetView }) {
  const { built, recommended } = view.summary.build;
  if (built >= recommended) return null;
  return (
    <p className="fix-first__build">
      {built} of {recommended} recommended components are built.{" "}
      <Link href={buildHref(view.config.id)}>Open Build</Link>, or{" "}
      <Link href={`/targets/${encodeURIComponent(view.config.id)}/auto`}>
        build the rest with Claude
      </Link>
      .
    </p>
  );
}

function FixFirst({ summary, view }: { summary: Summary; view: TargetView }) {
  const top = summary.topGap;
  const action = nextAction(view.summary);
  if (action === "build") {
    return (
      <section className="fix-first" aria-label="Top gap">
        <p className="fix-first__lead">Nothing built yet.</p>
        <BuildPrompt view={view} />
      </section>
    );
  }
  if (action === "evaluate") {
    return (
      <section className="fix-first" aria-label="Top gap">
        <p className="fix-first__lead">Nothing checked yet.</p>
        <p className="fix-first__gap">
          Press Evaluate all below to run the live check of every built component.
        </p>
        <BuildPrompt view={view} />
      </section>
    );
  }
  if (top === null) {
    return (
      <section className="fix-first" aria-label="Top gap">
        <p className="fix-first__lead">
          Nothing to fix first: every component is established or not needed.
        </p>
        <BuildPrompt view={view} />
      </section>
    );
  }
  const [title] = titlesFor(view.components, [top.component]);
  const dependents = top.dependents.length;
  return (
    <section className="fix-first" aria-label="Top gap">
      <p className="fix-first__lead">
        Fix first: {title} is {stateLabel(top.state)}.
      </p>
      <p className="fix-first__gap">{shortGap(top.gap)}</p>
      {dependents > 0 && (
        <p>
          {dependents === 1 ? "1 component depends" : `${dependents} components depend`} on it (
          {titlesFor(view.components, top.dependents).join(", ")}). Their checks are unproven until
          this is fixed.
        </p>
      )}
      <BuildPrompt view={view} />
    </section>
  );
}

function Tally({ summary }: { summary: Summary }) {
  const total = COMPONENT_STATES.reduce((sum, state) => sum + summary.tuple[state], 0);
  return (
    <div className="field">
      <div className="statebar" role="img" aria-label={`${total} components by state`}>
        {COMPONENT_STATES.filter((state) => summary.tuple[state] > 0).map((state) => (
          <span
            key={state}
            className={`statebar__seg statebar__seg--${state}`}
            style={{ flex: summary.tuple[state] }}
          />
        ))}
      </div>
      <ul className="tally" aria-label="Components by state">
        {COMPONENT_STATES.map((state) => (
          <li key={state}>
            <strong>{summary.tuple[state]}</strong> <StateMark state={state} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function NotBuilt({ targetId, component }: { targetId: string; component: string }) {
  return (
    <>
      Not built. <Link href={buildHref(targetId, component)}>Open Build.</Link>
    </>
  );
}

function RegisterRow({
  row,
  targetId,
  dependencies,
}: {
  row: SummaryRow;
  targetId: string;
  dependencies: string[];
}) {
  const href = `/targets/${encodeURIComponent(targetId)}/${row.component}`;
  return (
    <tr>
      <td>
        <Link href={href}>{row.title}</Link>
      </td>
      <td>
        <StateMark state={row.state} />
      </td>
      <td className="register__gap">
        {row.built ? (
          row.gap === null ? (
            "-"
          ) : (
            shortGap(row.gap)
          )
        ) : (
          <NotBuilt targetId={targetId} component={row.component} />
        )}
        {dependencies.length > 0 && (
          <p className="hint">
            Depends on {dependencies.join(", ")}, which {dependencies.length === 1 ? "is" : "are"}{" "}
            not established.
          </p>
        )}
      </td>
      <td>
        {row.ranAt === null ? "never" : <time dateTime={row.ranAt}>{shortTime(row.ranAt)}</time>}
      </td>
    </tr>
  );
}

function Register({
  summary,
  view,
  targetId,
}: {
  summary: Summary;
  view: TargetView;
  targetId: string;
}) {
  return (
    <div className="scroll-x">
      <table className="register">
        <thead>
          <tr>
            <th scope="col">Component</th>
            <th scope="col">State</th>
            <th scope="col">What the check saw</th>
            <th scope="col">Last check</th>
          </tr>
        </thead>
        <tbody>
          {summary.rows.map((row) => (
            <RegisterRow
              key={row.component}
              row={row}
              targetId={targetId}
              dependencies={titlesFor(view.components, row.unprovenDependencies)}
            />
          ))}
        </tbody>
      </table>
      <p className="hint">
        What the check saw: the check&apos;s own words for why it did not report established. A dash
        means it did.
      </p>
    </div>
  );
}

function RebuildLink({ targetId, unresolved }: { targetId: string; unresolved: string[] }) {
  const query = encodeURIComponent(unresolved.join(","));
  return (
    <span className="hint">
      Or{" "}
      <Link href={`/targets/${encodeURIComponent(targetId)}/auto?components=${query}`}>
        rebuild {unresolved.length === 1 ? "it" : "them"} with Claude
      </Link>
      : new settings and files for only {unresolved.length === 1 ? "that" : "those"}, at the usual
      per-component cost.
    </span>
  );
}

function Outcome({ outcome }: { outcome: EvaluateAllResult | string }) {
  if (typeof outcome === "string") return <p className="notice notice--error">{outcome}</p>;
  const kept = outcome.skipped.length;
  return (
    <p className="hint">
      Report written to <code>{outcome.reportPath}</code> at revision{" "}
      <code>{outcome.targetRevision}</code>
      {kept > 0 && `; ${kept} established ${kept === 1 ? "component" : "components"} kept`}.
    </p>
  );
}

function RunButtons({
  retry,
  evaluateNext,
  running,
  disabled,
  count,
  onRun,
}: {
  retry: boolean;
  evaluateNext: boolean;
  running: "all" | "unresolved" | null;
  disabled: boolean;
  count: number;
  onRun: (only?: "unresolved") => void;
}) {
  return (
    <div className="actions">
      {retry && (
        <button
          type="button"
          className={buttonClass(true)}
          disabled={disabled}
          onClick={() => onRun("unresolved")}
        >
          {running === "unresolved"
            ? "Re-running the unresolved checks"
            : `Retry ${count} unresolved`}
        </button>
      )}
      <button
        type="button"
        className={buttonClass(evaluateNext)}
        disabled={disabled}
        onClick={() => onRun()}
      >
        {running === "all" ? "Running every built check" : "Evaluate all"}
      </button>
      <span className="hint">
        {retry
          ? "Retry re-runs the checks that did not report established, and anything that depends on them."
          : "Runs the live check of every built component, in dependency order."}
      </span>
    </div>
  );
}

/**
 * The run controls under the register. With unresolved components the pen-filled action is
 * Retry unresolved, which re-runs only the checks that did not report established (and what
 * depends on them); Evaluate all stays beside it, quiet. Before the first check, Evaluate all
 * is the action.
 */
function EvaluateAll({
  targetId,
  action,
  unresolved,
  onDone,
}: {
  targetId: string;
  action: ReturnType<typeof nextAction>;
  unresolved: string[];
  onDone: () => void;
}) {
  const { token } = useToken();
  const [running, setRunning] = useState<"all" | "unresolved" | null>(null);
  const [outcome, setOutcome] = useState<EvaluateAllResult | string | null>(null);
  const run = async (only?: "unresolved") => {
    if (token === null) return;
    setRunning(only ?? "all");
    try {
      setOutcome(await api.evaluateAll(token, targetId, only));
    } catch (error) {
      setOutcome(errorText(error));
    } finally {
      setRunning(null);
      onDone();
    }
  };
  const retry = action === "fix" && unresolved.length > 0;
  return (
    <div className="field">
      <RunButtons
        retry={retry}
        evaluateNext={action === "evaluate"}
        running={running}
        disabled={token === null || running !== null}
        count={unresolved.length}
        onRun={(only) => void run(only)}
      />
      {retry && <RebuildLink targetId={targetId} unresolved={unresolved} />}
      {outcome !== null && <Outcome outcome={outcome} />}
    </div>
  );
}

function TargetHeader({ view, onSettled }: { view: TargetView; onSettled: () => void }) {
  const { config } = view;
  return (
    <section className="field hero">
      <h1>{config.label}</h1>
      <dl className="meta">
        <div>
          <dt>Repo</dt>
          <dd className="mono">{config.repoPath}</dd>
        </div>
        <div>
          <dt>Studio folder</dt>
          <dd className="mono">{config.studioPath}</dd>
        </div>
        <div>
          <dt>Task</dt>
          <dd>{config.task}</dd>
        </div>
        <div>
          <dt>Runtime</dt>
          <dd>{RUNTIME_LABELS[config.orchestration.adapter] ?? config.orchestration.adapter}</dd>
        </div>
        <CodeGraphMeta view={view} />
      </dl>
      <CodeGraphControls view={view} onSettled={onSettled} />
    </section>
  );
}

/** One target: what to fix first, every component's state, evaluate all, and the lab. */
export function Dashboard({ targetId }: { targetId: string }) {
  const fetchView = useCallback(() => api.target(targetId), [targetId]);
  const [view, reload] = useLoad(fetchView);
  if (view.status === "loading") return <Skeleton label="Loading target" rows={4} />;
  if (view.status === "error") {
    return (
      <p className="notice notice--error">
        Could not load target {targetId}: {view.message} <Link href="/">Back to targets</Link>
      </p>
    );
  }
  const { summary } = view.data;
  return (
    <>
      <TargetHeader view={view.data} onSettled={reload} />
      <BaselineSheet view={view.data} onSettled={reload} />
      <FixFirst summary={summary} view={view.data} />
      <section className="sheet" aria-labelledby="components-heading">
        <h2 id="components-heading">Components</h2>
        <Tally summary={summary} />
        <Register summary={summary} view={view.data} targetId={targetId} />
        <EvaluateAll
          targetId={targetId}
          action={nextAction(summary)}
          unresolved={unresolvedComponents(summary.rows)}
          onDone={reload}
        />
      </section>
      <LabControls targetId={targetId} />
      <StudioUsageSheet
        config={view.data.config}
        folded={summary.build.built === 0}
        onSaved={reload}
      />
    </>
  );
}
