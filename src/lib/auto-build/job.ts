/**
 * The automated build: for every recommended component in build order, propose its settings
 * with Claude (each prompt sees the settings saved so far), save what validates through the
 * same config path as the UI, then plan and write every built component's files. Every step
 * is a job event, so the page shows a live log.
 */
import { diffLines } from "diff";

import { genContext } from "@/lib/api/gen-context";
import { missingOf } from "@/lib/api/views";
import type { HandlerDeps } from "@/lib/api/handlers";
import type { AgentHost } from "@/lib/agent/policy";
import type { ModelAlias } from "@/lib/agent/types";
import { composeBuildPlan } from "@/lib/build/combined-plan";
import { buildOrder, recommend } from "@/lib/build/recommend";
import { getComponent, type ComponentName } from "@/lib/components/registry";
import { hasSavedSettings, settingsOf, withSettings } from "@/lib/config/component-settings";
import {
  componentConfigSchema,
  targetConfigSchema,
  type TargetConfig,
} from "@/lib/config/target-config";
import { applyPlan, type GenerationPlan } from "@/lib/generation/apply";
import type { JobFn } from "@/lib/jobs/job-runner";
import { ensureCodeGraph } from "@/lib/settings-proposal/code-graph/index-job";
import { configuredSummary } from "@/lib/settings-proposal/configured";
import { proposeOnce } from "@/lib/settings-proposal/job";
import type { ProposalRecord } from "@/lib/settings-proposal/record";
import { z } from "zod";

export interface AutoBuildRun {
  model: ModelAlias;
  maxBudgetUsd: number;
  jobId: () => string;
}

type Emit = (message: string) => void;

type Tally = {
  saved: string[];
  kept: string[];
  left: string[];
  skipped: string[];
  costUsd: number;
};

/** Recommended components (not `no`) that have a settings schema, in build order. */
export async function plannedComponents(
  deps: HandlerDeps,
  cfg: TargetConfig,
): Promise<{ names: ComponentName[]; skipped: string[] }> {
  const ctx = genContext(deps, cfg);
  const built = new Set<string>();
  for (const name of buildOrder()) {
    if ((await missingOf(getComponent(name), ctx)).length === 0) built.add(name);
  }
  const names: ComponentName[] = [];
  const skipped: string[] = [];
  for (const rec of recommend(cfg, built)) {
    if (rec.include === "no") skipped.push(`${rec.title}: ${rec.because}`);
    else if (componentConfigSchema(rec.component) !== undefined) names.push(rec.component);
  }
  return { names, skipped };
}

/** Merges one component's settings into the config, validates the whole, and stores it. */
export async function saveSettings(
  deps: HandlerDeps,
  cfg: TargetConfig,
  name: ComponentName,
  settings: unknown,
): Promise<{ cfg: TargetConfig } | { error: string }> {
  const parsed = targetConfigSchema.safeParse(withSettings(cfg, name, settings));
  if (!parsed.success) return { error: z.prettifyError(parsed.error) };
  await deps.writeConfig(parsed.data);
  return { cfg: parsed.data };
}

function leftReason(record: ProposalRecord): string {
  if (record.settings === null) return record.note ?? record.run.outcome;
  const pointers = Object.keys(record.errors);
  return `${pointers.length} field(s) need attention: ${pointers.slice(0, 3).join(", ")}`;
}

function changeLine(change: GenerationPlan["changes"][number]): string {
  let added = 0;
  let removed = 0;
  for (const part of diffLines(change.before ?? "", change.after)) {
    if (part.added) added += part.count ?? 0;
    if (part.removed) removed += part.count ?? 0;
  }
  const kind = change.before === null ? "new file" : "changed";
  return `  ${change.path}: +${added} -${removed} (${kind})`;
}

/** Plans and writes the files of every component that has settings; logs each path. */
async function writeFiles(
  deps: HandlerDeps,
  cfg: TargetConfig,
  names: ComponentName[],
  emit: Emit,
): Promise<string[]> {
  const readFile = (p: string) => deps.readRepoFile(cfg.studioPath, p);
  const plan = await composeBuildPlan(names, cfg, genContext(deps, cfg));
  emit(`planning files for ${names.length} component(s): ${plan.changes.length} change(s)`);
  for (const change of plan.changes) emit(changeLine(change));
  const result = await applyPlan(plan, readFile, (p, s) =>
    deps.writeRepoFile(cfg.studioPath, p, s),
  );
  if ("refused" in result) {
    emit(`write refused at ${result.refused}: ${result.reason}`);
    return [];
  }
  emit(`wrote ${result.applied.length} file(s)`);
  return result.applied;
}

async function proposeAndSave(
  deps: HandlerDeps,
  cfg: TargetConfig,
  host: AgentHost,
  step: { name: ComponentName; run: AutoBuildRun; emit: Emit; signal: AbortSignal; tally: Tally },
): Promise<TargetConfig> {
  const { name, run, emit, tally } = step;
  const component = getComponent(name);
  const configured = configuredSummary(cfg, name);
  const record = await proposeOnce(
    deps,
    cfg,
    host,
    { component, ...run, ...(configured === undefined ? {} : { configured }) },
    { emit, signal: step.signal },
  );
  tally.costUsd += record.run.cost_usd ?? 0;
  if (!record.valid || record.settings === null) {
    emit(`${component.title}: left as a proposal; ${leftReason(record)}`);
    tally.left.push(name);
    return cfg;
  }
  const saved = await saveSettings(deps, cfg, name, record.settings);
  if ("error" in saved) {
    emit(`${component.title}: not saved, the config would be invalid: ${saved.error}`);
    tally.left.push(name);
    return cfg;
  }
  emit(`${component.title}: settings saved`);
  tally.saved.push(name);
  return saved.cfg;
}

function summary(tally: Tally, written: string[]): string {
  const cost = `$${tally.costUsd.toFixed(2)}`;
  return (
    `done: ${tally.saved.length} saved, ${tally.kept.length} kept, ${tally.left.length} left ` +
    `as proposals, ${tally.skipped.length} skipped, ${written.length} file(s) written, ${cost}`
  );
}

/**
 * Builds the automated build job. Settings already saved are kept; a proposal that fails
 * validation is left for the Build page; the files of every component with settings are
 * planned together and written at the end. Cancelling stops before the next component.
 */
export function autoBuildJob(
  deps: HandlerDeps,
  start: TargetConfig,
  host: AgentHost,
  run: AutoBuildRun,
): JobFn {
  return async (emit, signal) => {
    emit(`automated build with ${run.model}, budget $${run.maxBudgetUsd} per component`);
    const graph = await ensureCodeGraph(deps, start, emit);
    if (!graph.ok) emit(`continuing without the code graph: ${graph.reason}`);
    const { names, skipped } = await plannedComponents(deps, start);
    for (const line of skipped) emit(`skipped ${line}`);
    const tally: Tally = { saved: [], kept: [], left: [], skipped, costUsd: 0 };
    let cfg = start;
    for (const [index, name] of names.entries()) {
      const title = getComponent(name).title;
      if (signal.aborted) {
        emit(`cancelled before ${title}`);
        break;
      }
      if (hasSavedSettings(settingsOf(cfg, name))) {
        emit(`${title}: settings already saved, kept`);
        tally.kept.push(name);
        continue;
      }
      emit(`--- ${title} (${index + 1} of ${names.length})`);
      cfg = await proposeAndSave(deps, cfg, host, { name, run, emit, signal, tally });
    }
    const ready = names.filter((name) => hasSavedSettings(settingsOf(cfg, name)));
    const written =
      signal.aborted || ready.length === 0 ? [] : await writeFiles(deps, cfg, ready, emit);
    emit(summary(tally, written));
  };
}
