import type { ProbeResult } from "@/lib/adapters/types";
import { initialSetupRecord, instructionBody } from "@/lib/components/local-validation/generate";
import {
  classifyReadiness,
  REQUIRED_KINDS,
  runReadiness,
} from "@/lib/components/local-validation/readiness";
import {
  labUpScript,
  readinessScript,
  stopScript,
} from "@/lib/components/local-validation/scripts";
import type { Component, EvalCtx, GenCtx } from "@/lib/components/types";
import { targetRevision } from "@/lib/evidence/git";
import type { ComponentState, ResultRecord } from "@/lib/evidence/record";
import { planChanges, type GenerationPlan } from "@/lib/generation/apply";
import type { FileChange } from "@/lib/generation/diff";
import { upsertMarkerBlock } from "@/lib/generation/markers";

const NAME = "local-validation";
const SETUP_RECORD = ".work/setup-record.md";
const MAX_OUTPUT_CHARS = 500;
const LIMIT = "probes observe only what their commands returned at run time; no claim beyond that";

async function plan(ctx: GenCtx): Promise<GenerationPlan> {
  const { cfg, readFile } = ctx;
  const instructionPath = cfg.agentInstructionFile;
  const instructionBefore = await readFile(instructionPath);
  const changes: FileChange[] = [
    {
      path: instructionPath,
      before: instructionBefore,
      after: upsertMarkerBlock(instructionBefore ?? "", NAME, instructionBody(cfg)),
    },
  ];
  const scripts: [string, string][] = [
    ["scripts/lab-up.sh", labUpScript(cfg)],
    ["scripts/readiness.sh", readinessScript(cfg)],
    ["scripts/stop.sh", stopScript(cfg)],
  ];
  for (const [path, after] of scripts) {
    changes.push({ path, before: await readFile(path), after });
  }
  if ((await readFile(SETUP_RECORD)) === null) {
    changes.push({ path: SETUP_RECORD, before: null, after: initialSetupRecord() });
  }
  return planChanges(changes);
}

function truncate(output: string): string {
  return output.slice(0, MAX_OUTPUT_CHARS);
}

function observedLine(probe: ProbeResult): string {
  return `${probe.kind} probe ${probe.ok ? "ok" : "FAILED"}: ${truncate(probe.output)}`;
}

function notEstablishedReasons(probes: ProbeResult[]): string[] {
  if (probes.length === 0) {
    return ["no readiness probes ran, so readiness is not established"];
  }
  const missing = REQUIRED_KINDS.filter((kind) => !probes.some((p) => p.kind === kind));
  const failed = probes.filter((p) => !p.ok).map((p) => p.kind);
  return [
    ...missing.map((kind) => `no ${kind} probe ran, so readiness is not established`),
    ...failed.map((kind) => `the ${kind} probe failed, so readiness is not established`),
  ];
}

function gapProbe(state: ComponentState, probes: ProbeResult[]): ProbeResult | undefined {
  if (state === "blocked") {
    return probes.find((p) => p.kind === "normal-operation" && !p.ok);
  }
  return probes.find((p) => !p.ok);
}

function interpretation(
  state: ComponentState,
  probes: ProbeResult[],
  gap: ProbeResult | undefined,
): string[] {
  if (state === "blocked") {
    const others = probes.filter((p) => !p.ok && p !== gap);
    return [
      "app answers (reach ok) while the normal-operation probe fails: a dependency in the " +
        "chain is down; this is a preserved blocker, not a failure of the harness",
      ...others.map((p) => `the ${p.kind} probe also failed`),
    ];
  }
  if (state === "established") {
    return ["all three probes passed"];
  }
  return notEstablishedReasons(probes);
}

function openQuestions(state: ComponentState): string[] {
  if (state === "blocked") {
    return ["which dependency is down? inspect the container logs"];
  }
  if (state === "established") {
    return ["does the normal-operation probe exercise every dependency the task relies on?"];
  }
  return [
    "was the runtime started with bash scripts/lab-up.sh, and are all three probes configured?",
  ];
}

async function evaluate(ctx: EvalCtx): Promise<ResultRecord> {
  const probes = await runReadiness(ctx);
  const state = classifyReadiness(probes);
  const gap = gapProbe(state, probes);
  return {
    component: NAME,
    state,
    observed: probes.map(observedLine),
    interpreted: interpretation(state, probes, gap),
    openQuestions: openQuestions(state),
    limit: LIMIT,
    evidencePaths: [],
    gap: gap === undefined ? null : truncate(gap.output),
    ranAt: new Date().toISOString(),
    targetRevision: await targetRevision(ctx.cfg.repoPath, ctx.run),
  };
}

function describe(): string {
  return (
    "Local Validation tells the agent how to start the target, what it may touch, and how to " +
    "check that the target really works. Readiness is three probes: reach (the app answers), " +
    "tool (the needed tools run) and normal-operation (a real request travels the dependency " +
    "chain). Started is not working: an HTTP 200 or a running container while a dependency is " +
    "down is reported as blocked, never as established."
  );
}

/** The Local Validation component: boundary instructions, lab recipes and three-probe readiness. */
export const localValidation: Component = { name: NAME, describe, plan, evaluate };
