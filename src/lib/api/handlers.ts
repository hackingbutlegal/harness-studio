/**
 * Framework-free API handlers: each validates its body, checks the caller's authorization
 * result, and delegates to the libraries. Next.js route files only parse, authorize, call
 * and serialize.
 *
 * Handlers refuse an unauthorized caller with `{ refused: "unauthorized", reason }` rather
 * than throwing. An invalid body throws `BadRequestError`; a library failure throws `Error`.
 */
import { join } from "node:path";

import { z } from "zod";

import { parseBody } from "@/lib/api/errors";
import { LAB_ACTIONS, runLab } from "@/lib/api/lab";
import { ensureRepoDir, readRepoFile, writeRepoFile } from "@/lib/api/repo-fs";
import { getAdapter } from "@/lib/adapters/registry";
import type { Adapter, StatusResult } from "@/lib/adapters/types";
import { COMPONENT_NAMES, getComponent } from "@/lib/components/registry";
import {
  readAuthoritativeConfig,
  readRunRecord,
  removeRunRecord,
  writeAuthoritativeConfig,
  writeMirror,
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
  /** Writes the authoritative config and its repo mirror. */
  writeConfig: (cfg: TargetConfig) => Promise<void>;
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
export type ConfirmResult = { stored: TargetConfig } | Refused;
export type PlanResult = GenerationPlan & { diffs: Record<string, string> };
export type LabResult = (StatusResult & { jobId?: string }) | Refused;
export type EvaluateResult = ResultRecord | Refused;

const SETUP_RECORD_FILE = ".work/setup-record.md";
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

function diffsOf(plan: GenerationPlan): Record<string, string> {
  const diffs: Record<string, string> = Object.create(null);
  for (const change of plan.changes) {
    diffs[change.path] = buildDiff(change);
  }
  return diffs;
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
  const record = await evaluator.evaluate({ cfg, adapter, run: deps.run });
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
 *   deps: The side-effecting dependencies; `productionDeps` wires the real libraries.
 *
 * Returns:
 *   `handleOnboard` (read tier): `{ repoPath }` to the detected draft config.
 *   `handleConfirm` (write tier): `{ confirm }` validated and stored as the target config.
 *   `handlePlan`: `{ targetId, component }` to the component's plan plus a unified diff per
 *     path; the plan is kept for `handleApply`. Planning writes nothing.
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
      await deps.writeConfig(cfg);
      return { stored: cfg };
    },

    async handlePlan(body: unknown): Promise<PlanResult> {
      const { targetId, component } = parseBody(componentBody, body, "plan");
      const planner = getComponent(component);
      const cfg = await deps.readConfig(targetId);
      const readFile = (p: string) => deps.readRepoFile(cfg.repoPath, p);
      const plan = await planner.plan({ cfg, readFile });
      planStore().set(planKey(cfg.id, plan.id), { repoPath: cfg.repoPath, plan });
      return { ...plan, diffs: diffsOf(plan) };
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

/** The real libraries: app store under the home directory, real repo files, real processes. */
export const productionDeps: HandlerDeps = {
  run: defaultRunner,
  getAdapter,
  readConfig: (targetId) => readAuthoritativeConfig(targetId),
  writeConfig: async (cfg) => {
    await writeAuthoritativeConfig(cfg);
    await ensureRepoDir(cfg.repoPath, ".work");
    await writeMirror(cfg);
  },
  detect: detectTarget,
  readRepoFile,
  writeRepoFile,
  ensureRepoDir,
  writeResult,
  readRunRecord: (targetId) => readRunRecord(targetId),
  writeRunRecord: (targetId, record) => writeRunRecord(targetId, record),
  removeRunRecord: (targetId) => removeRunRecord(targetId),
  jobs: { startJob, getJob },
  now: () => new Date(),
};

export const defaultHandlers: Handlers = createHandlers(productionDeps);
