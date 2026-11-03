/**
 * Read-tier views for the UI and the evaluate-all run. Everything shown is recomputed from the
 * app-owned config and the target's `.work/` files, so the UI never holds data the files do
 * not.
 */
import { isAbsolute, join, relative, sep } from "node:path";

import { z } from "zod";

import { BadRequestError, NotFoundError, parseBody } from "@/lib/api/errors";
import { genContext } from "@/lib/api/gen-context";
import { configFor, evaluateAndRecord, type HandlerDeps } from "@/lib/api/handlers";
import { workRelPath } from "@/lib/api/repo-fs";
import { APP_TASK_TYPES, bandFor, policyFromConfig, withinBand } from "@/lib/agent/policy";
import { MODEL_ALIASES, type ClaudeAvailability, type ModelAlias } from "@/lib/agent/types";
import { readStoredBaseline, type StoredBaseline } from "@/lib/baseline/read";
import { BASELINE_DIR, BASELINE_FILE } from "@/lib/baseline/record";
import { DEFAULT_BASELINE_BUDGET_USD, MAX_BASELINE_BUDGET_USD } from "@/lib/baseline/run";
import { recommend } from "@/lib/build/recommend";
import { listComponents, type ComponentName } from "@/lib/components/registry";
import type { Component, Decision, GenCtx, Proposal } from "@/lib/components/types";
import { TARGET_ID_PATTERN, type TargetConfig } from "@/lib/config/target-config";
import { targetRevision } from "@/lib/evidence/git";
import { parseResultRecord, type ComponentState, type ResultRecord } from "@/lib/evidence/record";
import { sha256 } from "@/lib/generation/apply";
import { renderReportMarkdown } from "@/lib/report/render";
import {
  orderByDependencies,
  summarize,
  type Summary,
  type SummaryEntry,
} from "@/lib/report/summary";
import { codeGraphView, type CodeGraphView } from "@/lib/settings-proposal/code-graph/status";
import { AUTO_BUILD_DEFAULT_MODEL } from "@/lib/auto-build/model";
import { readProposalRecord } from "@/lib/settings-proposal/read";
import type { ProposalRecord } from "@/lib/settings-proposal/record";

/** Largest `.work/` file the file view returns, in characters. */
export const MAX_FILE_CHARS = 256 * 1024;

export interface TargetListItem {
  id: string;
  label?: string;
  repoPath?: string;
  /** The sibling folder that holds everything the app wrote for this target. */
  studioPath?: string;
  task?: string;
  /** Set when the stored config cannot be read or is invalid. */
  error?: string;
}

export interface ComponentView {
  name: string;
  title: string;
  describe: string;
  dependsOn: readonly string[];
  missing: string[];
  result: ResultRecord | null;
  /** Why the stored result is not shown: invalid, or not written by this app. */
  resultError?: string;
  /** The result's evidence files as repo-relative `.work/` paths, for the file view. */
  evidenceFiles: string[];
  /** The ordered questions the user answers before generating; empty if the component fails. */
  decisions: Decision[];
  /** Proposed settings for this repo with the source of each value; none when `settings` is undefined. */
  proposal: Proposal;
  /** The verified record of the last Claude settings proposal; null when none or untrusted. */
  agentProposal: ProposalRecord | null;
  /** Why a proposal file on disk is not shown. */
  agentProposalError?: string;
}

/** The preserved baseline, its latest comparison, and what a new capture may use. */
export interface BaselineView extends StoredBaseline {
  /** Models in the `baseline-survey` band, cheapest first; the first is the default. */
  models: ModelAlias[];
  defaultBudgetUsd: number;
  maxBudgetUsd: number;
  /** Repo-relative baseline files to open in the file view. */
  files: string[];
}

/** How many of the recommended (`yes`) components are already built in the repo. */
export interface BuildProgress {
  built: number;
  recommended: number;
}

export interface TargetView {
  config: TargetConfig;
  components: ComponentView[];
  summary: Summary & { build: BuildProgress };
  baseline: BaselineView;
  /** Whether the local Claude Code answers, from `claude --version`. */
  claude: ClaudeAvailability;
  /** The GitNexus index in the studio clone: missing, stale or current against HEAD. */
  codeGraph: CodeGraphView;
  /** Models the automated build may use, cheapest first, and the one it starts with. */
  autoBuild: { models: ModelAlias[]; defaultModel: ModelAlias };
}

export interface EvaluateAllResult extends Summary {
  ranAt: string;
  targetRevision: string;
  reportPath: string;
  /** Built components not run because `only` kept their stored result; empty without `only`. */
  skipped: string[];
}

export interface FileView {
  path: string;
  content: string;
  truncated: boolean;
}

const evaluateAllBody = z.object({
  targetId: z.string().regex(TARGET_ID_PATTERN, "targetId must be a slug"),
  only: z.literal("unresolved").optional(),
});

/** States `only: "unresolved"` leaves alone: the stored result needs no retry. */
const RESOLVED_STATES: readonly ComponentState[] = ["established", "not-needed"];

/** One evaluate-all run: what it may skip, and what it has run and skipped so far. */
type EvaluatePass = {
  only: "unresolved" | undefined;
  hashes: Record<string, string>;
  ran: Set<string>;
  skipped: string[];
};

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function missingOf(component: Component, ctx: GenCtx): Promise<string[]> {
  try {
    return await component.missing(ctx);
  } catch (error) {
    return [`cannot check files: ${message(error)}`];
  }
}

/** The component's decisions, or none when it cannot list them; the dashboard must still load. */
export function decisionsOf(component: Component): Decision[] {
  try {
    return [...component.decisions()];
  } catch {
    return [];
  }
}

/** The verified Claude proposal record for a component, shaped for a view. */
export async function agentProposalOf(
  deps: HandlerDeps,
  cfg: TargetConfig,
  name: ComponentName,
): Promise<{ agentProposal: ProposalRecord | null; agentProposalError?: string }> {
  const stored = await readProposalRecord(deps, cfg, name);
  return {
    agentProposal: stored.record,
    ...(stored.error === undefined ? {} : { agentProposalError: stored.error }),
  };
}

/** The component's proposed settings for `cfg`; empty when it has none or throws. */
export function proposalOf(component: Component, cfg: TargetConfig): Proposal {
  try {
    return component.proposeSettings(cfg);
  } catch {
    return { settings: undefined, sources: {} };
  }
}

type Stored = { result: ResultRecord | null; resultError?: string };

const UNVERIFIED =
  "the result file was not written by this app, or changed after it was; run the check again";

function verified(text: string, name: string, hash: string | undefined): Stored {
  if (hash === undefined || sha256(text) !== hash) return { result: null, resultError: UNVERIFIED };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { result: null, resultError: "result file is not valid JSON" };
  }
  const parsed = parseResultRecord(raw);
  if ("error" in parsed) return { result: null, resultError: parsed.error };
  if (parsed.component !== name) {
    return { result: null, resultError: `result file names component ${parsed.component}` };
  }
  return { result: parsed };
}

/**
 * Reads `.work/results/<name>.json` and shows it only when its hash matches the one this app
 * recorded when it wrote the file; the target can plant or edit files under `.work/`.
 */
async function storedResult(
  deps: HandlerDeps,
  cfg: TargetConfig,
  name: string,
  hashes: Record<string, string>,
): Promise<Stored> {
  const rel = `.work/results/${name}.json`;
  let text: string | null;
  try {
    await deps.assertNoSymlinkParts(cfg.studioPath, rel);
    text = await deps.readRepoFile(cfg.studioPath, rel);
  } catch (error) {
    return { result: null, resultError: message(error) };
  }
  return text === null ? { result: null } : verified(text, name, hashes[name]);
}

/** The result file and its evidence paths, as repo-relative paths under `.work/`. */
function evidenceFiles(repoPath: string, result: ResultRecord | null): string[] {
  if (result === null) return [];
  const files = result.evidencePaths
    .map((p) => relative(repoPath, p).split(sep).join("/"))
    .filter((p) => p.startsWith(".work/") && !isAbsolute(p) && !p.split("/").includes(".."));
  return [...new Set([`.work/results/${result.component}.json`, ...files])];
}

function autoBuildView(cfg: TargetConfig): TargetView["autoBuild"] {
  const band = bandFor(policyFromConfig(cfg), APP_TASK_TYPES.settingsProposal);
  const models = MODEL_ALIASES.filter((model) => withinBand(model, band));
  const defaultModel = withinBand(AUTO_BUILD_DEFAULT_MODEL, band)
    ? AUTO_BUILD_DEFAULT_MODEL
    : band.floor;
  return { models, defaultModel };
}

function baselineView(cfg: TargetConfig, stored: StoredBaseline): BaselineView {
  const band = bandFor(policyFromConfig(cfg), APP_TASK_TYPES.baselineSurvey);
  const files =
    stored.baseline === null
      ? []
      : [`${BASELINE_DIR}/response.md`, `${BASELINE_DIR}/prompt.md`, BASELINE_FILE];
  return {
    ...stored,
    models: MODEL_ALIASES.filter((model) => withinBand(model, band)),
    defaultBudgetUsd: DEFAULT_BASELINE_BUDGET_USD,
    maxBudgetUsd: MAX_BASELINE_BUDGET_USD,
    files: stored.comparisonPath === null ? files : [...files, stored.comparisonPath],
  };
}

function buildProgress(cfg: TargetConfig, components: readonly ComponentView[]): BuildProgress {
  const built = new Set(components.filter((c) => c.missing.length === 0).map((c) => c.name));
  const wanted = recommend(cfg, built).filter((r) => r.include === "yes");
  return { built: wanted.filter((r) => r.built).length, recommended: wanted.length };
}

async function claudeStatus(deps: HandlerDeps): Promise<ClaudeAvailability> {
  try {
    return await deps.claudeAvailability();
  } catch (error) {
    return { available: false, version: null, reason: message(error) };
  }
}

/**
 * Lists every stored target with its label, repo path and task.
 *
 * Returns:
 *   One item per stored config; an unreadable or invalid config is listed with `error`.
 */
export async function listTargets(deps: HandlerDeps): Promise<TargetListItem[]> {
  const items: TargetListItem[] = [];
  for (const id of await deps.listTargetIds()) {
    try {
      const { label, repoPath, studioPath, task } = await deps.readConfig(id);
      items.push({ id, label, repoPath, studioPath, task });
    } catch (error) {
      items.push({ id, error: message(error) });
    }
  }
  return items;
}

/**
 * Builds the dashboard view for one target from its config and `.work/` files. The only
 * processes it runs are the Claude Code availability check (`claude --version`) and
 * `git rev-parse HEAD` for the code graph status.
 *
 * Throws:
 *   NotFoundError when no config is stored for `targetId`.
 */
export async function targetView(deps: HandlerDeps, targetId: string): Promise<TargetView> {
  const cfg = await configFor(deps, targetId);
  const ctx = genContext(deps, cfg);
  const hashes = await deps.readResultHashes(targetId);
  const components: ComponentView[] = [];
  for (const component of orderByDependencies(listComponents())) {
    const stored = await storedResult(deps, cfg, component.name, hashes);
    components.push({
      name: component.name,
      title: component.title,
      describe: component.describe(),
      dependsOn: component.dependsOn,
      missing: await missingOf(component, ctx),
      ...stored,
      evidenceFiles: evidenceFiles(cfg.studioPath, stored.result),
      decisions: decisionsOf(component),
      proposal: proposalOf(component, cfg),
      ...(await agentProposalOf(deps, cfg, component.name as ComponentName)),
    });
  }
  const entries: SummaryEntry[] = components.map((c) => ({
    node: c,
    missing: c.missing,
    result: c.result,
  }));
  const stored = await readStoredBaseline(deps, cfg);
  const summary = summarize(entries, { ...stored, currentRevision: null });
  return {
    config: cfg,
    components,
    summary: { ...summary, build: buildProgress(cfg, components) },
    baseline: baselineView(cfg, stored),
    claude: await claudeStatus(deps),
    codeGraph: await codeGraphView(deps, cfg),
    autoBuild: autoBuildView(cfg),
  };
}

/**
 * The stored result an `only: "unresolved"` pass keeps for a built component, or null when the
 * component must run: no `only`, a dependency that ran in this pass, no verified stored
 * result, or a stored state other than established or not-needed.
 */
async function keptResult(
  deps: HandlerDeps,
  cfg: TargetConfig,
  component: Component,
  pass: EvaluatePass,
): Promise<ResultRecord | null> {
  if (pass.only === undefined) return null;
  if (component.dependsOn.some((dep) => pass.ran.has(dep))) return null;
  const { result } = await storedResult(deps, cfg, component.name, pass.hashes);
  return result !== null && RESOLVED_STATES.includes(result.state) ? result : null;
}

async function evaluateEntry(
  deps: HandlerDeps,
  cfg: TargetConfig,
  component: Component,
  pass: EvaluatePass,
): Promise<SummaryEntry> {
  const missing = await missingOf(component, genContext(deps, cfg));
  if (missing.length > 0) return { node: component, missing, result: null };
  const kept = await keptResult(deps, cfg, component, pass);
  if (kept !== null) {
    pass.skipped.push(component.name);
    return { node: component, missing, result: kept };
  }
  pass.ran.add(component.name);
  try {
    return { node: component, missing, result: await evaluateAndRecord(deps, cfg, component) };
  } catch (error) {
    return { node: component, missing, result: null, error: message(error) };
  }
}

/**
 * Evaluates every built component in dependency order, then writes the report to
 * `.work/evaluation-YYYY-MM-DD.md` (UTC date; a later run that day replaces it). The report
 * compares against the verified baseline and its latest comparison, when they exist.
 *
 * A component that is not built is listed as not built and not run. A component whose
 * evaluation throws is recorded as `not-established` with the error; one whose record
 * cannot be written is listed with that error. The others still run.
 *
 * Args:
 *   body: `{ targetId, only? }`. With `only: "unresolved"`, a built component whose verified
 *     stored result is established or not-needed keeps that result and is not run, unless a
 *     component it depends on ran in this pass; its row shows the stored result.
 *
 * Returns:
 *   The summary, `ranAt`, `targetRevision`, `reportPath` and `skipped`: the built components
 *   not run because `only` kept their stored result (empty without `only`).
 *
 * Throws:
 *   BadRequestError for an invalid body; NotFoundError for an unknown target.
 */
export async function evaluateAll(deps: HandlerDeps, body: unknown): Promise<EvaluateAllResult> {
  const { targetId, only } = parseBody(evaluateAllBody, body, "evaluate-all");
  const cfg = await configFor(deps, targetId);
  const hashes = only === undefined ? {} : await deps.readResultHashes(targetId);
  const pass: EvaluatePass = { only, hashes, ran: new Set(), skipped: [] };
  const entries: SummaryEntry[] = [];
  for (const component of orderByDependencies(listComponents())) {
    entries.push(await evaluateEntry(deps, cfg, component, pass));
  }
  const ranAt = deps.now().toISOString();
  const revision = await targetRevision(cfg.repoPath, deps.run);
  const stored = await readStoredBaseline(deps, cfg);
  const summary = summarize(entries, { ...stored, currentRevision: revision });
  const rel = `.work/evaluation-${ranAt.slice(0, 10)}.md`;
  const { skipped } = pass;
  const header = { targetId, label: cfg.label, ranAt, targetRevision: revision, skipped };
  await deps.ensureRepoDir(cfg.studioPath, ".work");
  await deps.writeRepoFile(cfg.studioPath, rel, renderReportMarkdown(header, summary));
  const reportPath = join(cfg.studioPath, rel);
  return { ...summary, ranAt, targetRevision: revision, reportPath, skipped };
}

function workRel(path: string): string {
  if (!path.startsWith(".work/")) {
    throw new BadRequestError(`file path ${JSON.stringify(path)} must start with .work/`);
  }
  try {
    return workRelPath(path.slice(".work/".length));
  } catch (error) {
    throw new BadRequestError(message(error), { cause: error });
  }
}

/**
 * Reads one file under the target's `.work/` for the Evidence tab, at most
 * `MAX_FILE_CHARS` characters.
 *
 * Args:
 *   path: Repo-relative path that starts with `.work/`.
 *
 * Throws:
 *   BadRequestError for a path outside `.work/`; NotFoundError for an unknown target or a
 *   missing file; Error when the path resolves outside the repo through a symlink.
 */
export async function workFile(
  deps: HandlerDeps,
  targetId: string,
  path: string,
): Promise<FileView> {
  const cfg = await configFor(deps, targetId);
  const rel = workRel(path);
  await deps.assertNoSymlinkParts(cfg.studioPath, rel);
  const content = await deps.readRepoFile(cfg.studioPath, rel);
  if (content === null) throw new NotFoundError(`no file ${rel} in target ${targetId}`);
  const truncated = content.length > MAX_FILE_CHARS;
  return { path: rel, content: truncated ? content.slice(0, MAX_FILE_CHARS) : content, truncated };
}
