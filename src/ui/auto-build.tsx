"use client";

import Link from "next/link";
import { useCallback, useState } from "react";

import type { ModelAlias } from "@/lib/agent/types";
import type { TargetView } from "@/lib/api/views";
import type { BuildComponentView } from "@/lib/build/view";
import { buttonClass } from "@/ui/accent";
import { api, errorText } from "@/ui/api";
import { JobPanel, Spinner } from "@/ui/job-log";
import { stagesOf, type Stages, type Step, type StepState } from "@/ui/job-stages";
import { Skeleton } from "@/ui/skeleton";
import { useToken } from "@/ui/token-context";
import { useJobEvents, type JobFollow } from "@/ui/use-job-events";
import { useLoad } from "@/ui/use-load";

const STEP_WORD: Record<StepState, string> = {
  waiting: "waiting",
  proposing: "proposing",
  saved: "saved",
  kept: "kept",
  left: "left for Build",
  "not-run": "not run",
};

function useAutoBuild(targetId: string, onSettled: () => void) {
  const { token } = useToken();
  const [line, setLine] = useState<string | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const follow = useJobEvents(jobId, () => {
    setBusy(false);
    setLine((current) => (current === null ? null : current.replace(/ running$/, " finished")));
    onSettled();
  });
  const start = (model: ModelAlias, components?: string[]) => {
    if (token === null) return;
    setBusy(true);
    setLine(null);
    api.autoBuild(token, targetId, model, components).then(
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
  return { token, start, busy, line, follow, started: jobId !== null };
}

/** The rows the job will propose, in build order, before its first step event says so. */
function plannedSteps(rows: readonly BuildComponentView[]): Step[] {
  return rows
    .filter((row) => row.recommendation.include !== "no" && row.schema !== null)
    .map((row) => ({
      component: row.recommendation.component,
      title: row.recommendation.title,
      state: "waiting" as const,
      detail: null,
    }));
}

function StepGlyph({ state }: { state: StepState }) {
  if (state === "proposing") return <Spinner />;
  return (
    <svg viewBox="0 0 16 16" className="step__glyph" aria-hidden="true">
      {state === "waiting" && (
        <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeDasharray="2.5 2" />
      )}
      {state === "saved" && <circle cx="8" cy="8" r="6.5" fill="currentColor" />}
      {state === "kept" && (
        <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="2" />
      )}
      {state === "left" && (
        <path
          d="M8 2.5 14 13H2z"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
      )}
      {state === "not-run" && <path d="M4 8h8" stroke="currentColor" strokeWidth="2" />}
    </svg>
  );
}

function StepList({ steps }: { steps: readonly Step[] }) {
  return (
    <ol className="steps" aria-label="Components in build order">
      {steps.map((step, index) => (
        <li key={`${index}-${step.component}`} className={`step step--${step.state}`}>
          <span className="step__mark">
            <StepGlyph state={step.state} />
          </span>
          <span className="step__number mono">{index + 1}</span>
          <span className="step__title">{step.title || "…"}</span>
          <span className="step__state">{STEP_WORD[step.state]}</span>
          {step.detail !== null && <span className="step__detail hint">{step.detail}</span>}
        </li>
      ))}
    </ol>
  );
}

function phaseLine(stages: Stages): string | null {
  const detail = stages.phaseDetail === null ? "" : `: ${stages.phaseDetail}`;
  switch (stages.phase) {
    case "indexing":
      return `Indexing the code graph${detail}`;
    case "planning":
      return `Planning files${detail}`;
    case "writing":
      if (stages.written === null) return "Writing files";
      return stages.written === 0 ? `No files written${detail}` : `Wrote ${stages.written} files`;
    default:
      return null;
  }
}

function count(steps: readonly Step[], state: StepState): number {
  return steps.filter((step) => step.state === state).length;
}

function Outcome({ stages, follow, id }: { stages: Stages; follow: JobFollow; id: string }) {
  if (follow.state === null || follow.state === "running") return null;
  const { steps } = stages;
  const parts = [
    `${count(steps, "saved")} saved`,
    `${count(steps, "kept")} kept`,
    `${count(steps, "left")} left for Build`,
    `${stages.written ?? 0} files written`,
  ];
  return (
    <div className="outcome">
      <p className="outcome__lead">
        {follow.state === "done" ? "Harness built." : `Build ${follow.state}.`}{" "}
        <span className="outcome__counts">{parts.join(", ")}.</span>
      </p>
      <div className="actions">
        <Link href={`/targets/${id}`} className={buttonClass(follow.state === "done")}>
          Run the checks
        </Link>
        <Link href={`/targets/${id}/build`} className="button button--quiet">
          Review on Build
        </Link>
      </div>
    </div>
  );
}

function StageCard({
  run,
  planned,
  id,
}: {
  run: ReturnType<typeof useAutoBuild>;
  planned: Step[];
  id: string;
}) {
  const stages = stagesOf(run.follow.events, run.follow.state ?? "running");
  const steps = stages.steps.length > 0 ? stages.steps : planned;
  const phase = phaseLine(stages);
  const spent = stages.costUsd === null ? null : `$${stages.costUsd.toFixed(2)} spent so far`;
  return (
    <section className="sheet" aria-label="Build progress">
      <JobPanel line={run.line} follow={run.follow} aside={spent} logOpen={false}>
        <StepList steps={steps} />
        {phase !== null && <p className="phase">{phase}</p>}
        <Outcome stages={stages} follow={run.follow} id={id} />
      </JobPanel>
    </section>
  );
}

function RunCard({
  view,
  run,
  model,
  setModel,
  only,
}: {
  view: TargetView;
  run: ReturnType<typeof useAutoBuild>;
  model: ModelAlias;
  setModel: (model: ModelAlias) => void;
  /** The components to rebuild, or null for every recommended one. */
  only: string[] | null;
}) {
  const blocked = run.token === null || run.busy || !view.claude.available;
  const built = run.follow.state === "done";
  return (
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
          className={buttonClass(!built)}
          disabled={blocked}
          onClick={() => run.start(model, only ?? undefined)}
        >
          {run.busy
            ? "Building"
            : only === null
              ? "Build the harness with Claude"
              : "Rebuild with Claude"}
        </button>
      </div>
      <p className="hint">
        {view.claude.available
          ? "Roughly $0.05 to $0.30 per component on sonnet, several times that on opus, " +
            "capped per component. A stale code graph is indexed first."
          : `Claude Code is unavailable: ${view.claude.reason ?? "unknown reason"}`}
      </p>
      {run.token === null && <p className="hint">Paste the token at the top to run.</p>}
      <details className="how">
        <summary>How it works</summary>
        <p>
          Every recommended component is proposed in build order, each prompt seeing the settings
          saved so far. Settings you already saved are kept. A proposal that fails validation is
          left on the Build page with its fields marked. The files of every component with settings
          are written together at the end.
        </p>
      </details>
    </section>
  );
}

/** The `?components=a,b` of the page URL: the subset to rebuild, or null for every component. */
function componentsFromSearch(search: string): string[] | null {
  const raw = new URLSearchParams(search).get("components");
  if (raw === null) return null;
  const names = raw
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "");
  return names.length === 0 ? null : names;
}

function AutoBuildBody({ view, reload }: { view: TargetView; reload: () => void }) {
  const run = useAutoBuild(view.config.id, reload);
  const [model, setModel] = useState<ModelAlias>(view.autoBuild.defaultModel);
  const [only] = useState(() =>
    typeof window === "undefined" ? null : componentsFromSearch(window.location.search),
  );
  const fetchBuild = useCallback(() => api.buildView(view.config.id), [view.config.id]);
  const [build] = useLoad(fetchBuild);
  const allPlanned = build.status === "ready" ? plannedSteps(build.data.components) : [];
  const planned =
    only === null ? allPlanned : allPlanned.filter((step) => only.includes(step.component));
  const id = encodeURIComponent(view.config.id);
  return (
    <>
      <section className="field hero">
        <Link href={`/targets/${id}`} className="crumb">
          {view.config.label}
        </Link>
        <h1>{only === null ? "Build the harness with Claude" : "Rebuild with Claude"}</h1>
        <p className="lead">
          {only === null
            ? "Proposes settings for every recommended component, saves what validates, and " +
              "writes the files to the studio folder. The repo is only read."
            : `Proposes new settings for ${planned.map((s) => s.title).join(", ") || only.join(", ")} ` +
              "only, saves what validates, and writes their files. Everything else is left as it is."}
        </p>
      </section>
      <RunCard view={view} run={run} model={model} setModel={setModel} only={only} />
      {run.started && <StageCard run={run} planned={planned} id={id} />}
    </>
  );
}

/** The automated build page: one button, a model picker, and the run shown as stages. */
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
