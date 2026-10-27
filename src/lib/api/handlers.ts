/**
 * Framework-free API handlers: each validates its body, checks the caller's authorization
 * result, and delegates to the libraries. Next.js route files only parse, authorize, call
 * and serialize.
 *
 * Handlers refuse an unauthorized caller with `{ refused: "unauthorized", reason }` rather
 * than throwing. An invalid body throws `BadRequestError`; a library failure throws `Error`.
 */
import { homedir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { BadRequestError, parseBody } from "@/lib/api/errors";
import { excludeWorkDir } from "@/lib/api/git-exclude";
import { LAB_ACTIONS, runLab } from "@/lib/api/lab";
import { ensureRepoDir, readRepoFile, writeRepoFile } from "@/lib/api/repo-fs";
import { composeHandle } from "@/lib/adapters/compose-adapter";
import { getAdapter } from "@/lib/adapters/registry";
import type { Adapter, StatusResult } from "@/lib/adapters/types";
import { COMPONENT_NAMES, getComponent } from "@/lib/components/registry";
import {
  readAuthoritativeConfig,
  readRunRecord,
  removeRunRecord,
  writeAuthoritativeConfig,
  writeRunRecord,
  type RunRecord,
} from "@/lib/config/app-store";
import {
  TARGET_ID_PATTERN,
  targetConfigSchema,
  type TargetConfig,
} from "@/lib/config/target-config";
import { defaultRunner, type Runner } from "@/lib/evidence/git";
import { renderEvidenceMarkdown, writeResult, type ResultRecord } from "@/lib/evidence/record";
import { applyPlan, type ApplyResult, type GenerationPlan } from "@/lib/generation/apply";
import { buildDiff } from "@/lib/generation/diff";
import { getJob, startJob } from "@/lib/jobs/job-runner";
import { detectTarget, type DraftConfig } from "@/lib/onboarding/detect";
import type { AuthResult } from "@/lib/safety/auth";

/** Everything the handlers touch outside themselves; tests inject fakes. */
export interface HandlerDeps {
  run: Runner;
  getAdapter: (name: string) => Adapter;
  readConfig: (targetId: string) => Promise<TargetConfig>;
  /**
   * Stores a confirmed config: the authoritative copy, its repo mirror and the `.work/`
   * exclude entry. Returns notes for the user (empty when nothing needs their attention).
   */
  writeConfig: (cfg: TargetConfig, run: Runner) => Promise<string[]>;
  detect: (repoPath: string, run: Runner) => Promise<DraftConfig>;
  readRepoFile: (repoPath: string, rel: string) => Promise<string | null>;
  writeRepoFile: (repoPath: string, rel: string, content: string) => Promise<void>;
  /** Creates a repo directory without passing through a symlink; returns its path. */
  ensureRepoDir: (repoPath: string, rel: string) => Promise<string>;
  writeResult: (workDir: string, record: ResultRecord) => Promise<string>;
  readRunRecord: (targetId: string) => Promise<RunRecord | undefined>;
  writeRunRecord: (targetId: string, record: RunRecord) => Promise<void>;
  removeRunRecord: (targetId: string) => Promise<void>;
  jobs: { startJob: typeof startJob; getJob: typeof getJob };
  now: () => Date;
}

export type Refused = { refused: string; reason: string };
export type ConfirmResult = { stored: TargetConfig; notes: string[] } | Refused;
export type PlanResult =
  | (GenerationPlan & { diffs: Record<string, string>; unchanged: string[] })
  | Refused;
export type LabResult = (StatusResult & { jobId?: string }) | Refused;
export type EvaluateResult = ResultRecord | Refused;

const SETUP_RECORD_FILE = ".work/setup-record.md";
const MIRROR_FILE = ".work/harness-studio.json";
const PLANS_KEY = Symbol.for("harness-studio.plans");

type StoredPlan = { repoPath: string; plan: GenerationPlan };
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
const confirmBody = z.object({ confirm: z.unknown() });
const componentBody = z.object({ targetId, component: z.enum(COMPONENT_NAMES) });
const applyBody = z.object({ targetId, planId: nonEmpty });
const labBody = z.object({ targetId, action: z.enum(LAB_ACTIONS) });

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
  if (stored.repoPath !== cfg.repoPath) {
    const reason =
      `plan was made for repo ${stored.repoPath}, but target ${cfg.id} now points at ` +
      `${cfg.repoPath}; plan again`;
    return { refused: planId, reason };
  }
  return stored;
}

async function evaluate(deps: HandlerDeps, body: unknown): Promise<ResultRecord> {
  const { targetId, component } = parseBody(componentBody, body, "evaluate");
  const evaluator = getComponent(component);
  const cfg = await deps.readConfig(targetId);
  const adapter = deps.getAdapter(cfg.orchestration.adapter);
  await deps.ensureRepoDir(cfg.repoPath, ".work/results");
  const readFile = (p: string) => deps.readRepoFile(cfg.repoPath, p);
  const record = await evaluator.evaluate({ cfg, adapter, run: deps.run, readFile });
  const workDir = join(cfg.repoPath, ".work");
  const setupPath = join(cfg.repoPath, SETUP_RECORD_FILE);
  await deps.writeRepoFile(cfg.repoPath, SETUP_RECORD_FILE, renderEvidenceMarkdown(record));
  const resultPath = await deps.writeResult(workDir, { ...record, evidencePaths: [setupPath] });
  return { ...record, evidencePaths: [resultPath, setupPath] };
}

/**
 * Builds the API handlers over the given dependencies.
 *
 * Args:
 *   deps: The side-effecting dependencies; `createProductionDeps` wires the real libraries.
 *
 * Returns:
 *   `handleOnboard` (read tier): `{ repoPath }` to the detected draft config.
 *   `handleConfirm` (write tier): `{ confirm }` validated and stored as the target config.
 *   `handlePlan` (write tier): `{ targetId, component }` to the component's plan, a unified
 *     diff per changed path, and the `unchanged` paths; the plan is kept for `handleApply`.
 *     Planning writes nothing.
 *   `handleApply` (write tier): `{ targetId, planId }` applies a plan kept for that target
 *     and repo path, refusing if any base file changed. A successful apply forgets the
 *     plan; a refused one keeps it.
 *   `handleLab` (run tier): `{ targetId, action }`, see `runLab`.
 *   `handleEvaluate` (run tier): `{ targetId, component }` evaluates live, writes
 *     `.work/results/<component>.json` and `.work/setup-record.md`, and returns the record
 *     with both paths as `evidencePaths`.
 *   Every handler throws a `BadRequestError` naming the route on an invalid body.
 */
export function createHandlers(deps: HandlerDeps) {
  return {
    async handleOnboard(body: unknown): Promise<DraftConfig> {
      const { repoPath } = parseBody(onboardBody, body, "onboard");
      return deps.detect(repoPath, deps.run);
    },

    async handleConfirm(body: unknown, auth: AuthResult): Promise<ConfirmResult> {
      const refusal = unauthorized(auth);
      if (refusal !== undefined) return refusal;
      const { confirm } = parseBody(confirmBody, body, "onboard confirm");
      const cfg = parseBody(targetConfigSchema, confirm, "onboard confirm config");
      checkOrchestration(deps, cfg);
      const notes = await deps.writeConfig(cfg, deps.run);
      return { stored: cfg, notes };
    },

    async handlePlan(body: unknown, auth: AuthResult): Promise<PlanResult> {
      const refusal = unauthorized(auth);
      if (refusal !== undefined) return refusal;
      const { targetId, component } = parseBody(componentBody, body, "plan");
      const planner = getComponent(component);
      const cfg = await deps.readConfig(targetId);
      const readFile = (p: string) => deps.readRepoFile(cfg.repoPath, p);
      const plan = await planner.plan({ cfg, readFile });
      planStore().set(planKey(cfg.id, plan.id), { repoPath: cfg.repoPath, plan });
      return { ...plan, ...diffsOf(plan) };
    },

    async handleApply(body: unknown, auth: AuthResult): Promise<ApplyResult> {
      const refusal = unauthorized(auth);
      if (refusal !== undefined) return refusal;
      const { targetId, planId } = parseBody(applyBody, body, "apply");
      const cfg = await deps.readConfig(targetId);
      const stored = storedPlanFor(cfg, planId);
      if ("refused" in stored) return stored;
      const { repoPath } = cfg;
      const result = await applyPlan(
        stored.plan,
        (p) => deps.readRepoFile(repoPath, p),
        (p, s) => deps.writeRepoFile(repoPath, p, s),
      );
      if ("applied" in result) planStore().delete(planKey(cfg.id, planId));
      return result;
    },

    async handleLab(body: unknown, auth: AuthResult): Promise<LabResult> {
      const refusal = unauthorized(auth);
      if (refusal !== undefined) return refusal;
      const { targetId, action } = parseBody(labBody, body, "lab");
      return runLab(deps, await deps.readConfig(targetId), action);
    },

    async handleEvaluate(body: unknown, auth: AuthResult): Promise<EvaluateResult> {
      return unauthorized(auth) ?? evaluate(deps, body);
    },
  };
}

export type Handlers = ReturnType<typeof createHandlers>;

function errorCode(error: unknown): unknown {
  return error instanceof Error && "code" in error ? error.code : undefined;
}

/** Creates `<repo>/.work`, answering a missing or non-directory repoPath with a 400. */
async function ensureWorkDir(repoPath: string): Promise<void> {
  try {
    await ensureRepoDir(repoPath, ".work");
  } catch (error) {
    const code = errorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") {
      throw new BadRequestError(`repoPath ${repoPath} does not exist or is not a directory`, {
        cause: error,
      });
    }
    throw error;
  }
}

/**
 * Stores a confirmed config in order: `.work` first (so a bad repoPath stores nothing),
 * then the authoritative copy, then the repo mirror (never through a symlink), then the
 * `.work/` git exclude entry.
 */
async function writeConfirmedConfig(
  cfg: TargetConfig,
  run: Runner,
  storeRoot: string,
): Promise<string[]> {
  await ensureWorkDir(cfg.repoPath);
  await writeAuthoritativeConfig(cfg, storeRoot);
  await writeRepoFile(cfg.repoPath, MIRROR_FILE, `${JSON.stringify(cfg, null, 2)}\n`);
  return excludeWorkDir(cfg.repoPath, run);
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
    writeConfig: (cfg, run) => writeConfirmedConfig(cfg, run, storeRoot),
    detect: detectTarget,
    readRepoFile,
    writeRepoFile,
    ensureRepoDir,
    writeResult,
    readRunRecord: (targetId) => readRunRecord(targetId, storeRoot),
    writeRunRecord: (targetId, record) => writeRunRecord(targetId, record, storeRoot),
    removeRunRecord: (targetId) => removeRunRecord(targetId, storeRoot),
    jobs: { startJob, getJob },
    now: () => new Date(),
  };
}

export const defaultHandlers: Handlers = createHandlers(createProductionDeps());
