/**
 * Framework-free API handlers: each validates its body, checks the caller's authorization
 * result, and delegates to the libraries. Next.js route files only parse, authorize, call
 * and serialize.
 *
 * Handlers refuse an unauthorized caller with `{ refused: "unauthorized", reason }` rather
 * than throwing; invalid bodies and library failures throw.
 */
import { join } from "node:path";

import { z } from "zod";

import { removeRepoFile, readRepoFile, writeRepoFile } from "@/lib/api/repo-fs";
import { LAB_ACTIONS, runLab } from "@/lib/api/lab";
import { getAdapter } from "@/lib/adapters/registry";
import type { Adapter, StatusResult } from "@/lib/adapters/types";
import { getComponent } from "@/lib/components/registry";
import {
  readAuthoritativeConfig,
  writeAuthoritativeConfig,
  writeMirror,
} from "@/lib/config/app-store";
import { parseTargetConfig, type TargetConfig } from "@/lib/config/target-config";
import { defaultRunner, type Runner } from "@/lib/evidence/git";
import { renderEvidenceMarkdown, writeResult, type ResultRecord } from "@/lib/evidence/record";
import { applyPlan, type ApplyResult, type GenerationPlan } from "@/lib/generation/apply";
import { buildDiff } from "@/lib/generation/diff";
import { startJob } from "@/lib/jobs/job-runner";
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
  removeRepoFile: (repoPath: string, rel: string) => Promise<void>;
  writeResult: (workDir: string, record: ResultRecord) => Promise<string>;
  jobs: { startJob: typeof startJob };
  now: () => Date;
}

export type Refused = { refused: string; reason: string };
export type ConfirmResult = { stored: TargetConfig } | Refused;
export type PlanResult = GenerationPlan & { diffs: Record<string, string> };
export type LabResult = (StatusResult & { jobId?: string }) | Refused;
export type EvaluateResult = ResultRecord | Refused;

const SETUP_RECORD_FILE = ".work/setup-record.md";
const PLANS_KEY = Symbol.for("harness-studio.plans");

type StoredPlan = { targetId: string; plan: GenerationPlan };
type GlobalWithPlans = typeof globalThis & { [PLANS_KEY]?: Map<string, StoredPlan> };

/** Plans awaiting apply. On `globalThis` so it survives `next dev` module re-evaluation. */
function planStore(): Map<string, StoredPlan> {
  const holder = globalThis as GlobalWithPlans;
  holder[PLANS_KEY] ??= new Map();
  return holder[PLANS_KEY];
}

const id = z.string().min(1);
const onboardBody = z.object({ repoPath: id });
const confirmBody = z.object({ confirm: z.unknown() });
const componentBody = z.object({ targetId: id, component: id });
const applyBody = z.object({ targetId: id, planId: id });
const labBody = z.object({ targetId: id, action: z.enum(LAB_ACTIONS) });

function parseBody<T>(schema: z.ZodType<T>, body: unknown, route: string): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new Error(`Invalid ${route} request body: ${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}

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

function storedPlanFor(planId: string, targetId: string): StoredPlan | Refused {
  const stored = planStore().get(planId);
  if (stored === undefined) {
    return { refused: planId, reason: "unknown or expired plan id" };
  }
  if (stored.targetId !== targetId) {
    const reason = `plan was made for target ${stored.targetId}, not ${targetId}`;
    return { refused: planId, reason };
  }
  return stored;
}

async function evaluate(deps: HandlerDeps, body: unknown): Promise<ResultRecord> {
  const { targetId, component } = parseBody(componentBody, body, "evaluate");
  const evaluator = getComponent(component);
  const cfg = await deps.readConfig(targetId);
  const adapter = deps.getAdapter(cfg.orchestration.adapter);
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
 *   `handleApply` (write tier): `{ targetId, planId }` applies a kept plan for that target,
 *     refusing if any base file changed, then forgets the plan.
 *   `handleLab` (run tier): `{ targetId, action }`, see `runLab`.
 *   `handleEvaluate` (run tier): `{ targetId, component }` evaluates live, writes
 *     `.work/results/<component>.json` and `.work/setup-record.md`, and returns the record
 *     with both paths as `evidencePaths`.
 *   Every handler throws an Error naming the route on an invalid body.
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
      const cfg = parseTargetConfig(parseBody(confirmBody, body, "onboard confirm").confirm);
      await deps.writeConfig(cfg);
      return { stored: cfg };
    },

    async handlePlan(body: unknown): Promise<PlanResult> {
      const { targetId, component } = parseBody(componentBody, body, "plan");
      const planner = getComponent(component);
      const cfg = await deps.readConfig(targetId);
      const readFile = (p: string) => deps.readRepoFile(cfg.repoPath, p);
      const plan = await planner.plan({ cfg, readFile });
      planStore().set(plan.id, { targetId, plan });
      return { ...plan, diffs: diffsOf(plan) };
    },

    async handleApply(body: unknown, auth: AuthResult): Promise<ApplyResult> {
      const refusal = unauthorized(auth);
      if (refusal !== undefined) return refusal;
      const { targetId, planId } = parseBody(applyBody, body, "apply");
      const stored = storedPlanFor(planId, targetId);
      if ("refused" in stored) return stored;
      const { repoPath } = await deps.readConfig(targetId);
      const result = await applyPlan(
        stored.plan,
        (p) => deps.readRepoFile(repoPath, p),
        (p, s) => deps.writeRepoFile(repoPath, p, s),
      );
      if ("applied" in result) planStore().delete(planId);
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
    await writeMirror(cfg);
  },
  detect: detectTarget,
  readRepoFile,
  writeRepoFile,
  removeRepoFile,
  writeResult,
  jobs: { startJob },
  now: () => new Date(),
};

export const defaultHandlers: Handlers = createHandlers(productionDeps);
