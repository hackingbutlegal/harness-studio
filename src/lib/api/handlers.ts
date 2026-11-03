/**
 * Framework-free API handlers: each validates its body, checks the caller's authorization
 * result, and delegates to the libraries. Next.js route files only parse, authorize, call
 * and serialize.
 *
 * Handlers refuse an unauthorized caller with `{ refused: "unauthorized", reason }` rather
 * than throwing. An invalid body throws `BadRequestError`; a library failure throws `Error`.
 */
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";

import { z } from "zod";

import { BadRequestError, NotFoundError, parseBody } from "@/lib/api/errors";
import { LAB_ACTIONS, runLab } from "@/lib/api/lab";
import {
  assertNoSymlinkParts,
  ensureRepoDir,
  readRepoFile,
  removeRepoFile,
  workRelPath,
  writeRepoFile,
} from "@/lib/api/repo-fs";
import { genContext } from "@/lib/api/gen-context";
import { composeHandle } from "@/lib/adapters/compose-adapter";
import { claudeAvailability, claudePluginEval, claudeRunner } from "@/lib/agent/claude-runner";
import { createAgentHost, policyFromConfig } from "@/lib/agent/policy";
import {
  MODEL_ALIASES,
  type AgentRunner,
  type ClaudeAvailability,
  type PluginEvalRunner,
} from "@/lib/agent/types";
import { getAdapter } from "@/lib/adapters/registry";
import { listRepoDir } from "@/lib/baseline/list-dir";
import { BASELINE_ACTIONS, runBaseline, type BaselineResult } from "@/lib/baseline/run";
import type { Adapter, StatusResult } from "@/lib/adapters/types";
import { composeBuildPlan, type BuildPlan } from "@/lib/build/combined-plan";
import { COMPONENT_NAMES, getComponent } from "@/lib/components/registry";
import type { Component, EvalCtx } from "@/lib/components/types";
import {
  listTargetIds,
  readAuthoritativeConfig,
  readResultHashes,
  readRunRecord,
  removeRunRecord,
  removeTargetFiles,
  writeAuthoritativeConfig,
  writeResultHash,
  writeRunRecord,
  type RunRecord,
} from "@/lib/config/app-store";
import {
  TARGET_ID_PATTERN,
  targetConfigSchema,
  type TargetConfig,
} from "@/lib/config/target-config";
import { freeStudioPath, studioDirProblem } from "@/lib/api/studio-dir";
import { studioPathProblem } from "@/lib/config/studio";
import { defaultRunner, targetRevision, type Runner } from "@/lib/evidence/git";
import {
  renderEvidenceMarkdown,
  serializeResult,
  writeResult,
  type ResultRecord,
} from "@/lib/evidence/record";
import { applyPlan, sha256, type ApplyResult, type GenerationPlan } from "@/lib/generation/apply";
import { buildDiff } from "@/lib/generation/diff";
import { getJob, startJob } from "@/lib/jobs/job-runner";
import { detectTarget, type DraftConfig } from "@/lib/onboarding/detect";
import type { AuthResult } from "@/lib/safety/auth";
import { runCodeGraphIndex, type CodeGraphResult } from "@/lib/settings-proposal/code-graph/run";
import { runSettingsProposal, type SettingsProposalResult } from "@/lib/settings-proposal/run";
import { runAutoBuild, type AutoBuildResult } from "@/lib/auto-build/run";

/** Everything the handlers touch outside themselves; tests inject fakes. */
export interface HandlerDeps {
  run: Runner;
  getAdapter: (name: string) => Adapter;
  readConfig: (targetId: string) => Promise<TargetConfig>;
  listTargetIds: () => Promise<string[]>;
  /**
   * Stores a confirmed config: the studio folder and its `.work/`, the authoritative copy and
   * the mirror under the studio folder. Returns notes for the user (empty when none).
   */
  writeConfig: (cfg: TargetConfig) => Promise<string[]>;
  detect: (repoPath: string, run: Runner) => Promise<DraftConfig>;
  readRepoFile: (repoPath: string, rel: string) => Promise<string | null>;
  writeRepoFile: (repoPath: string, rel: string, content: string) => Promise<void>;
  /** Removes a regular repo file, never a symlink; a missing file is fine. */
  removeRepoFile: (repoPath: string, rel: string) => Promise<void>;
  /** Creates a repo directory without passing through a symlink; returns its path. */
  ensureRepoDir: (repoPath: string, rel: string) => Promise<string>;
  /** Refuses a repo path any existing part of which is a symlink. */
  assertNoSymlinkParts: (repoPath: string, rel: string) => Promise<void>;
  /** Entry names of a repo directory, sorted; null when it does not exist. */
  listDir: (repoPath: string, rel: string) => Promise<string[] | null>;
  writeResult: (workDir: string, record: ResultRecord) => Promise<string>;
  /** Hashes of the result files this app wrote, kept in the app store, keyed by component. */
  readResultHashes: (targetId: string) => Promise<Record<string, string>>;
  writeResultHash: (targetId: string, component: string, hash: string) => Promise<void>;
  readRunRecord: (targetId: string) => Promise<RunRecord | undefined>;
  writeRunRecord: (targetId: string, record: RunRecord) => Promise<void>;
  removeRunRecord: (targetId: string) => Promise<void>;
  /** Removes every app-owned file for the target; the studio folder and the repo stay. */
  removeTarget: (targetId: string) => Promise<void>;
  /** The first sibling studio path with nothing at it: `_studio`, else `_studio_2`, `_3`... */
  freeStudioPath: (repoPath: string) => Promise<string>;
  jobs: { startJob: typeof startJob; getJob: typeof getJob };
  /** Runs the user's local Claude Code headlessly; tests inject a scripted double. */
  agentRunner: AgentRunner;
  /** Runs `claude plugin eval` with the user's local Claude Code; tests inject a double. */
  pluginEval: PluginEvalRunner;
  claudeAvailability: () => Promise<ClaudeAvailability>;
  now: () => Date;
}

export type Refused = { refused: string; reason: string };
export type ConfirmResult = { stored: TargetConfig; notes: string[] } | Refused;
export type PlanResult =
  | (GenerationPlan & { diffs: Record<string, string>; unchanged: string[] })
  | Refused;
export type BuildPlanResult =
  | (BuildPlan & { diffs: Record<string, string>; unchanged: string[] })
  | Refused;
export type LabResult = (StatusResult & { jobId?: string }) | Refused;
export type EvaluateResult = ResultRecord | Refused;
export type { AutoBuildResult, BaselineResult, CodeGraphResult, SettingsProposalResult };

const MIRROR_FILE = ".work/harness-studio.json";
const PLANS_KEY = Symbol.for("harness-studio.plans");

type StoredPlan = { studioPath: string; plan: GenerationPlan | BuildPlan };
type GlobalWithPlans = typeof globalThis & { [PLANS_KEY]?: Map<string, StoredPlan> };

/**
 * Plans awaiting apply, keyed by `<targetId>:<planId>` so identical plans for two targets
 * stay independent. On `globalThis` so it survives `next dev` module re-evaluation.
 */
function planStore(): Map<string, StoredPlan> {
  const holder = globalThis as GlobalWithPlans;
  holder[PLANS_KEY] ??= new Map();
  return holder[PLANS_KEY];
}

const nonEmpty = z.string().min(1);
const targetId = z.string().regex(TARGET_ID_PATTERN, "targetId must be a slug");
const onboardBody = z.object({ repoPath: nonEmpty });
const confirmBody = z.object({ confirm: z.unknown(), replace: z.boolean().optional() });
const componentBody = z.object({ targetId, component: z.enum(COMPONENT_NAMES) });
const buildPlanBody = z.object({ targetId, components: z.array(z.enum(COMPONENT_NAMES)).min(1) });
const applyBody = z.object({ targetId, planId: nonEmpty });
const labBody = z.object({ targetId, action: z.enum(LAB_ACTIONS) });
const baselineBody = z.object({
  targetId,
  action: z.enum(BASELINE_ACTIONS),
  model: z.enum(MODEL_ALIASES).optional(),
  maxBudgetUsd: z.number().positive().optional(),
});
const codeGraphBody = z.object({ targetId });
/** `components` are checked by `runAutoBuild`, which refuses an unknown or unrecommended name. */
const autoBuildBody = z.object({
  targetId,
  model: z.enum(MODEL_ALIASES).optional(),
  components: z.array(nonEmpty).min(1).optional(),
});

function unauthorized(auth: AuthResult): Refused | undefined {
  return auth.ok ? undefined : { refused: "unauthorized", reason: auth.reason };
}

/** Builds a unified diff per changed path; paths whose content would not change are listed. */
function diffsOf(plan: GenerationPlan): { diffs: Record<string, string>; unchanged: string[] } {
  const diffs: Record<string, string> = Object.create(null);
  const unchanged: string[] = [];
  for (const change of plan.changes) {
    if (change.before === change.after) {
      unchanged.push(change.path);
    } else {
      diffs[change.path] = buildDiff(change);
    }
  }
  return { diffs, unchanged };
}

/** Refuses a config whose studio folder is not a sibling `<repo-dir>_studio[_n]`. */
function checkStudioPath(cfg: TargetConfig): void {
  const problem = studioPathProblem(cfg.repoPath, cfg.studioPath);
  if (problem !== undefined) {
    throw new BadRequestError(`Invalid onboard confirm config: ${problem}`);
  }
}

/** The stored config for `id`, or undefined when none is stored or it cannot be read. */
async function storedConfig(deps: HandlerDeps, id: string): Promise<TargetConfig | undefined> {
  if (!(await deps.listTargetIds()).includes(id)) return undefined;
  try {
    return await deps.readConfig(id);
  } catch {
    return undefined;
  }
}

/**
 * Settles which studio folder a confirm may use. A replaced target keeps the folder it has:
 * moving it would strand the files already written. A new target takes the first free sibling,
 * `_studio`, else `_studio_2`, `_3` and so on, so an earlier import's folder is never shared or
 * overwritten; a config naming a taken folder is refused with the free one, and detecting
 * again proposes it.
 */
async function studioPathRefusal(
  deps: HandlerDeps,
  cfg: TargetConfig,
  stored: TargetConfig | undefined,
): Promise<Refused | undefined> {
  if (stored !== undefined) {
    if (cfg.studioPath === stored.studioPath) return undefined;
    throw new BadRequestError(
      `Invalid onboard confirm config: studioPath cannot change from ${stored.studioPath}; ` +
        "remove the target and onboard it again to start in a new folder",
    );
  }
  const free = await deps.freeStudioPath(cfg.repoPath);
  if (cfg.studioPath === free) return undefined;
  return {
    refused: cfg.id,
    reason:
      `studio folder ${cfg.studioPath} already exists; a new target takes ${free}. ` +
      "Detect the repo again to pick it up",
  };
}

/** Refuses at confirm a config whose adapter is unknown or whose handle that adapter rejects. */
function checkOrchestration(deps: HandlerDeps, cfg: TargetConfig): void {
  try {
    deps.getAdapter(cfg.orchestration.adapter);
    if (cfg.orchestration.adapter === "compose") composeHandle(cfg);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new BadRequestError(`Invalid onboard confirm config: ${message}`, { cause: error });
  }
}

function planKey(targetId: string, planId: string): string {
  return `${targetId}:${planId}`;
}

function storedPlanFor(cfg: TargetConfig, planId: string): StoredPlan | Refused {
  const stored = planStore().get(planKey(cfg.id, planId));
  if (stored === undefined) {
    return { refused: planId, reason: "unknown plan id" };
  }
  if (stored.studioPath !== cfg.studioPath) {
    const reason =
      `plan was made for ${stored.studioPath}, but target ${cfg.id} now writes to ` +
      `${cfg.studioPath}; plan again`;
    return { refused: planId, reason };
  }
  return stored;
}

/** Builds the live-evaluation context for one target. */
export function evalContext(deps: HandlerDeps, cfg: TargetConfig): EvalCtx {
  const { repoPath, studioPath } = cfg;
  return {
    cfg,
    adapter: deps.getAdapter(cfg.orchestration.adapter),
    run: deps.run,
    readFile: (p) => deps.readRepoFile(studioPath, p),
    readTarget: (p) => deps.readRepoFile(repoPath, p),
    writeWorkFile: async (rel, content) => {
      const path = workRelPath(rel);
      await deps.ensureRepoDir(studioPath, dirname(path));
      await deps.writeRepoFile(studioPath, path, content);
      return join(studioPath, path);
    },
    agent: createAgentHost(
      deps.agentRunner,
      deps.claudeAvailability,
      policyFromConfig(cfg),
      deps.pluginEval,
    ),
    now: deps.now,
  };
}

/**
 * Records a result: the rendered evidence markdown at the component's `evidenceFile`, then
 * `.work/results/<component>.json`, then that file's hash in the app store, which is how the
 * dashboard tells a result this app wrote from one the target planted or edited.
 *
 * Returns:
 *   The record; `evidencePaths` lists the result file, the component's own evidence and
 *   the markdown file.
 */
export async function recordResult(
  deps: HandlerDeps,
  cfg: TargetConfig,
  evaluator: Component,
  record: ResultRecord,
): Promise<ResultRecord> {
  await deps.ensureRepoDir(cfg.studioPath, ".work/results");
  await deps.ensureRepoDir(cfg.studioPath, dirname(evaluator.evidenceFile));
  const evidencePath = join(cfg.studioPath, evaluator.evidenceFile);
  await deps.writeRepoFile(cfg.studioPath, evaluator.evidenceFile, renderEvidenceMarkdown(record));
  const stored = { ...record, evidencePaths: [...record.evidencePaths, evidencePath] };
  const resultPath = await deps.writeResult(join(cfg.studioPath, ".work"), stored);
  await deps.writeResultHash(cfg.id, record.component, sha256(serializeResult(stored)));
  return { ...stored, evidencePaths: [resultPath, ...stored.evidencePaths] };
}

/** The record kept when a component's evaluation throws, so no older result stays current. */
async function errorRecord(
  deps: HandlerDeps,
  cfg: TargetConfig,
  component: string,
  error: unknown,
): Promise<ResultRecord> {
  const text = error instanceof Error ? error.message : String(error);
  return {
    component,
    state: "not-established",
    observed: [],
    interpreted: [`the live check stopped with an error inside the app: ${text}`],
    openQuestions: ["fix the error above and run the check again"],
    limit: "the check did not complete, so nothing was observed",
    evidencePaths: [],
    gap: `evaluation error: ${text}`,
    ranAt: deps.now().toISOString(),
    targetRevision: await targetRevision(cfg.repoPath, deps.run),
  };
}

/**
 * Evaluates one component live and records the result, see `recordResult`. An evaluation
 * that throws is recorded as `not-established` with the error as its gap.
 *
 * Throws:
 *   Error only when the record itself cannot be written.
 */
export async function evaluateAndRecord(
  deps: HandlerDeps,
  cfg: TargetConfig,
  evaluator: Component,
): Promise<ResultRecord> {
  await deps.ensureRepoDir(cfg.studioPath, ".work/results");
  let record: ResultRecord;
  try {
    record = await evaluator.evaluate(evalContext(deps, cfg));
  } catch (error) {
    record = await errorRecord(deps, cfg, evaluator.name, error);
  }
  return recordResult(deps, cfg, evaluator, record);
}

async function evaluate(deps: HandlerDeps, body: unknown): Promise<ResultRecord> {
  const { targetId, component } = parseBody(componentBody, body, "evaluate");
  const evaluator = getComponent(component);
  return evaluateAndRecord(deps, await configFor(deps, targetId), evaluator);
}

async function applyStored(
  deps: HandlerDeps,
  body: unknown,
  auth: AuthResult,
  route: string,
): Promise<ApplyResult> {
  const refusal = unauthorized(auth);
  if (refusal !== undefined) return refusal;
  const { targetId, planId } = parseBody(applyBody, body, route);
  const cfg = await configFor(deps, targetId);
  const stored = storedPlanFor(cfg, planId);
  if ("refused" in stored) return stored;
  const { studioPath } = cfg;
  const result = await applyPlan(
    stored.plan,
    (p) => deps.readRepoFile(studioPath, p),
    (p, s) => deps.writeRepoFile(studioPath, p, s),
  );
  if ("applied" in result) planStore().delete(planKey(cfg.id, planId));
  return result;
}

/**
 * Builds the API handlers over the given dependencies.
 *
 * Args:
 *   deps: The side-effecting dependencies; `createProductionDeps` wires the real libraries.
 *
 * Returns:
 *   `handleOnboard` (read tier): `{ repoPath }` to the detected draft config.
 *   `handleConfirm` (write tier): `{ confirm, replace? }` validated and stored as the target
 *     config; an id that is already stored is refused unless `replace` is true.
 *   `handlePlan` (write tier): `{ targetId, component }` to the component's plan, a unified
 *     diff per changed path, and the `unchanged` paths; the plan is kept for `handleApply`.
 *     Planning writes nothing.
 *   `handleApply` (write tier): `{ targetId, planId }` applies a plan kept for that target
 *     and repo path, refusing if any base file changed. A successful apply forgets the
 *     plan; a refused one keeps it.
 *   `handleBuildPlan` (write tier): `{ targetId, components }` to one merged plan for those
 *     components, planned in dependency order; kept for `handleBuildApply`.
 *   `handleBuildApply` (write tier): `handleApply` for a build plan; one refusal covers the
 *     whole build.
 *   `handleLab` (run tier): `{ targetId, action }`, see `runLab`.
 *   `handleEvaluate` (run tier): `{ targetId, component }` evaluates live and records it,
 *     see `evaluateAndRecord`.
 *   `handleBaseline` (run tier): `{ targetId, action, model?, maxBudgetUsd? }` starts a
 *     baseline capture or comparison job, see `runBaseline`.
 *   `handleCodeGraph` (run tier): `{ targetId }` starts the GitNexus index job, see
 *     `runCodeGraphIndex`.
 *   `handleSettingsProposal` (run tier): `{ targetId, component }` starts a job that asks
 *     Claude Code to propose that component's settings, see `runSettingsProposal`.
 *   `handleAutoBuild` (run tier): `{ targetId, model?, components? }` starts the automated
 *     build, limited to `components` when given, see `runAutoBuild`.
 *   Every handler throws a `BadRequestError` naming the route on an invalid body.
 */
export function createHandlers(deps: HandlerDeps) {
  return {
    async handleOnboard(body: unknown): Promise<DraftConfig> {
      const { repoPath } = parseBody(onboardBody, body, "onboard");
      if (!isAbsolute(repoPath)) {
        throw new BadRequestError(
          `repoPath ${JSON.stringify(repoPath)} is relative; use an absolute path, for ` +
            "example /Users/you/code/app",
        );
      }
      return deps.detect(repoPath, deps.run);
    },

    async handleConfirm(body: unknown, auth: AuthResult): Promise<ConfirmResult> {
      const refusal = unauthorized(auth);
      if (refusal !== undefined) return refusal;
      const { confirm, replace } = parseBody(confirmBody, body, "onboard confirm");
      const cfg = parseBody(targetConfigSchema, confirm, "onboard confirm config");
      checkOrchestration(deps, cfg);
      checkStudioPath(cfg);
      if (replace !== true) {
        const taken = await takenRefusal(deps, cfg.id);
        if (taken !== undefined) return taken;
      }
      const studio = await studioPathRefusal(deps, cfg, await storedConfig(deps, cfg.id));
      if (studio !== undefined) return studio;
      const notes = await deps.writeConfig(cfg);
      return { stored: cfg, notes };
    },

    async handlePlan(body: unknown, auth: AuthResult): Promise<PlanResult> {
      const refusal = unauthorized(auth);
      if (refusal !== undefined) return refusal;
      const { targetId, component } = parseBody(componentBody, body, "plan");
      const planner = getComponent(component);
      const cfg = await configFor(deps, targetId);
      const plan = await planner.plan(genContext(deps, cfg));
      planStore().set(planKey(cfg.id, plan.id), { studioPath: cfg.studioPath, plan });
      return { ...plan, ...diffsOf(plan) };
    },

    async handleBuildPlan(body: unknown, auth: AuthResult): Promise<BuildPlanResult> {
      const refusal = unauthorized(auth);
      if (refusal !== undefined) return refusal;
      const { targetId, components } = parseBody(buildPlanBody, body, "build plan");
      const cfg = await configFor(deps, targetId);
      const plan = await composeBuildPlan(components, cfg, genContext(deps, cfg));
      planStore().set(planKey(cfg.id, plan.id), { studioPath: cfg.studioPath, plan });
      return { ...plan, ...diffsOf(plan) };
    },

    async handleApply(body: unknown, auth: AuthResult): Promise<ApplyResult> {
      return applyStored(deps, body, auth, "apply");
    },

    async handleBuildApply(body: unknown, auth: AuthResult): Promise<ApplyResult> {
      return applyStored(deps, body, auth, "build apply");
    },

    async handleLab(body: unknown, auth: AuthResult): Promise<LabResult> {
      const refusal = unauthorized(auth);
      if (refusal !== undefined) return refusal;
      const { targetId, action } = parseBody(labBody, body, "lab");
      return runLab(deps, await configFor(deps, targetId), action);
    },

    async handleEvaluate(body: unknown, auth: AuthResult): Promise<EvaluateResult> {
      return unauthorized(auth) ?? evaluate(deps, body);
    },

    async handleBaseline(body: unknown, auth: AuthResult): Promise<BaselineResult> {
      const refusal = unauthorized(auth);
      if (refusal !== undefined) return refusal;
      const { targetId, ...req } = parseBody(baselineBody, body, "baseline");
      return runBaseline(deps, await configFor(deps, targetId), req);
    },

    async handleCodeGraph(body: unknown, auth: AuthResult): Promise<CodeGraphResult> {
      const refusal = unauthorized(auth);
      if (refusal !== undefined) return refusal;
      const { targetId } = parseBody(codeGraphBody, body, "code-graph");
      return runCodeGraphIndex(deps, await configFor(deps, targetId));
    },

    async handleSettingsProposal(body: unknown, auth: AuthResult): Promise<SettingsProposalResult> {
      const refusal = unauthorized(auth);
      if (refusal !== undefined) return refusal;
      const { targetId, component } = parseBody(componentBody, body, "settings-proposal");
      return runSettingsProposal(deps, await configFor(deps, targetId), component);
    },

    async handleAutoBuild(body: unknown, auth: AuthResult): Promise<AutoBuildResult> {
      const refusal = unauthorized(auth);
      if (refusal !== undefined) return refusal;
      const { targetId, ...req } = parseBody(autoBuildBody, body, "auto-build");
      return runAutoBuild(deps, await configFor(deps, targetId), req);
    },
  };
}

export type Handlers = ReturnType<typeof createHandlers>;

/**
 * Reads a stored target's config, or throws NotFoundError (a 404) when no target has that
 * id, so an unknown id is answered the same way on every route.
 */
export async function configFor(deps: HandlerDeps, targetId: string): Promise<TargetConfig> {
  if (!TARGET_ID_PATTERN.test(targetId) || !(await deps.listTargetIds()).includes(targetId)) {
    throw new NotFoundError(`unknown target ${JSON.stringify(targetId)}; onboard it first`);
  }
  return deps.readConfig(targetId);
}

export type RemoveResult = { removed: string; studioPath: string | null } | Refused;

/**
 * Forgets a stored target: removes its config, result hashes, allowlist and lab run record
 * from the app store. The studio folder and the repo are left as they are, so the files
 * already written can be read or thrown away by hand.
 *
 * Refuses while this app has a lab run recorded for the target, because the record is the
 * only handle on the containers it started; stop the lab first.
 *
 * Throws:
 *   NotFoundError when no target has that id. A config that cannot be read is still removed,
 *   since removing it is the way out of that state.
 */
export async function removeTarget(deps: HandlerDeps, targetId: string): Promise<RemoveResult> {
  if (!TARGET_ID_PATTERN.test(targetId) || !(await deps.listTargetIds()).includes(targetId)) {
    throw new NotFoundError(`unknown target ${JSON.stringify(targetId)}; nothing to remove`);
  }
  if ((await deps.readRunRecord(targetId)) !== undefined) {
    return {
      refused: targetId,
      reason: `target ${targetId} has a lab run this app started; stop the lab before removing it`,
    };
  }
  let studioPath: string | null = null;
  try {
    studioPath = (await deps.readConfig(targetId)).studioPath;
  } catch {
    studioPath = null;
  }
  await deps.removeTarget(targetId);
  return { removed: targetId, studioPath };
}

async function takenRefusal(deps: HandlerDeps, id: string): Promise<Refused | undefined> {
  if (!(await deps.listTargetIds()).includes(id)) return undefined;
  const { repoPath } = await deps.readConfig(id);
  return {
    refused: id,
    reason:
      `target ${id} already exists at ${repoPath}; send replace: true to replace it, ` +
      "or open its page to edit it",
  };
}

function errorCode(error: unknown): unknown {
  return error instanceof Error && "code" in error ? error.code : undefined;
}

/**
 * Creates the studio folder next to the repo and `.work` inside it. A missing repo, a repo
 * that is not a directory, or a studio path that exists as a file answers with a 400.
 */
async function ensureStudioDir(cfg: TargetConfig): Promise<void> {
  const problem = await studioDirProblem(cfg.repoPath, cfg.studioPath);
  if (problem !== undefined) throw new BadRequestError(problem);
  await mkdir(cfg.studioPath, { recursive: false }).catch((error: unknown) => {
    if (errorCode(error) !== "EEXIST") throw error;
  });
  await ensureRepoDir(cfg.studioPath, ".work");
}

/**
 * Stores a confirmed config in order: the studio folder and its `.work` first (so a bad
 * repoPath stores nothing), then the authoritative copy, then the mirror under the studio
 * folder (never through a symlink). The repo itself is not written.
 */
async function writeConfirmedConfig(cfg: TargetConfig, storeRoot: string): Promise<string[]> {
  await ensureStudioDir(cfg);
  await writeAuthoritativeConfig(cfg, storeRoot);
  await writeRepoFile(cfg.studioPath, MIRROR_FILE, `${JSON.stringify(cfg, null, 2)}\n`);
  return [];
}

/**
 * Wires the real libraries: the app store, real repo files and real processes.
 *
 * Args:
 *   storeRoot: Directory that holds `.harness-studio`; defaults to the home directory.
 *
 * Returns:
 *   Dependencies for `createHandlers`.
 */
export function createProductionDeps(storeRoot: string = homedir()): HandlerDeps {
  return {
    run: defaultRunner,
    getAdapter,
    readConfig: (targetId) => readAuthoritativeConfig(targetId, storeRoot),
    listTargetIds: () => listTargetIds(storeRoot),
    writeConfig: (cfg) => writeConfirmedConfig(cfg, storeRoot),
    detect: detectTarget,
    readRepoFile,
    writeRepoFile,
    removeRepoFile,
    ensureRepoDir,
    assertNoSymlinkParts,
    listDir: listRepoDir,
    writeResult,
    readResultHashes: (targetId) => readResultHashes(targetId, storeRoot),
    writeResultHash: (targetId, component, hash) =>
      writeResultHash(targetId, component, hash, storeRoot),
    readRunRecord: (targetId) => readRunRecord(targetId, storeRoot),
    writeRunRecord: (targetId, record) => writeRunRecord(targetId, record, storeRoot),
    removeRunRecord: (targetId) => removeRunRecord(targetId, storeRoot),
    removeTarget: (targetId) => removeTargetFiles(targetId, storeRoot),
    freeStudioPath,
    jobs: { startJob, getJob },
    agentRunner: claudeRunner,
    pluginEval: claudePluginEval,
    claudeAvailability,
    now: () => new Date(),
  };
}

/** The production dependencies, shared by the handlers and the read views. */
export const defaultDeps: HandlerDeps = createProductionDeps();

export const defaultHandlers: Handlers = createHandlers(defaultDeps);
