import { keepEnds } from "@/lib/adapters/probes";
import type { ProbeResult } from "@/lib/adapters/types";
import { decisions, proposeSettings } from "@/lib/components/local-validation/guide";
import { propose } from "@/lib/components/local-validation/propose";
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
import type { TargetConfig } from "@/lib/config/target-config";
import { targetRevision } from "@/lib/evidence/git";
import { limitFrom } from "@/lib/evidence/limit";
import type { ComponentState, ResultRecord } from "@/lib/evidence/record";
import { planChanges, type GenerationPlan } from "@/lib/generation/apply";
import type { FileChange } from "@/lib/generation/diff";
import { hasMarkerBlock, upsertMarkerBlock } from "@/lib/generation/markers";

const NAME = "local-validation";
const SETUP_RECORD = ".work/setup-record.md";
const MAX_OUTPUT_CHARS = 500;
const TAIL_CHARS = 200;
const LIMIT = "probes observe only what their commands returned at run time; no claim beyond that";
const BLOCKED_LIMIT = `${LIMIT}; no log tail is captured in this version`;
const SCRIPTS: [string, (cfg: TargetConfig) => string][] = [
  ["scripts/lab-up.sh", labUpScript],
  ["scripts/readiness.sh", readinessScript],
  ["scripts/stop.sh", stopScript],
];

async function plan(ctx: GenCtx): Promise<GenerationPlan> {
  const { cfg, readFile, readTarget } = ctx;
  const instructionPath = cfg.agentInstructionFile;
  const instructionBefore = await readFile(instructionPath);
  const repoHasInstructions = (await readTarget(instructionPath)) !== null;
  const body = instructionBody(cfg, repoHasInstructions);
  const changes: FileChange[] = [
    {
      path: instructionPath,
      before: instructionBefore,
      after: upsertMarkerBlock(instructionBefore ?? "", NAME, body),
    },
  ];
  for (const [path, build] of SCRIPTS) {
    changes.push({ path, before: await readFile(path), after: build(cfg) });
  }
  if ((await readFile(SETUP_RECORD)) === null) {
    changes.push({ path: SETUP_RECORD, before: null, after: initialSetupRecord() });
  }
  return planChanges(changes);
}

function truncate(output: string): string {
  return keepEnds(output, MAX_OUTPUT_CHARS, TAIL_CHARS);
}

function verdict(probe: ProbeResult): string {
  if (probe.timedOut === true) return "TIMED OUT";
  return probe.ok ? "ok" : "FAILED";
}

function observedLine(probe: ProbeResult): string {
  return `${probe.kind} probe ${verdict(probe)}: ${truncate(probe.output)}`;
}

/** The gap column text: the probe's output, led by the fact that it was killed when it was. */
function gapText(gap: ProbeResult): string {
  const output = truncate(gap.output);
  return gap.timedOut === true ? `probe killed at its time limit; output: ${output}` : output;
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
    const why =
      gap?.timedOut === true
        ? "app answers (reach ok) but the normal-operation probe did not finish within the " +
          "probe's time limit, so nothing is known about the dependency chain; this is a " +
          "preserved blocker, not a failure of the harness"
        : "app answers (reach ok) while the normal-operation probe fails: a dependency in the " +
          "chain is down; this is a preserved blocker, not a failure of the harness";
    return [why, ...others.map((p) => `the ${p.kind} probe also failed`)];
  }
  if (state === "established") {
    return ["all three probes passed"];
  }
  return notEstablishedReasons(probes);
}

function openQuestions(state: ComponentState, cfg: TargetConfig, timedOut: boolean): string[] {
  if (state === "blocked" && timedOut) {
    return ["which shorter command exercises the same dependency chain?"];
  }
  if (state === "blocked") {
    const where =
      cfg.orchestration.adapter === "compose"
        ? "inspect the container logs"
        : "inspect the service's own logs";
    return [`which dependency is down? ${where}`];
  }
  if (state === "established") {
    return ["does the normal-operation probe exercise every dependency the task relies on?"];
  }
  return [
    "was the runtime started with bash scripts/lab-up.sh, and are all three probes configured?",
  ];
}

/** Lists what `plan` would have written but the repo lacks: the marker block and scripts. */
async function missing(ctx: GenCtx): Promise<string[]> {
  const parts: string[] = [];
  const instructionFile = ctx.cfg.agentInstructionFile;
  const instruction = await ctx.readFile(instructionFile);
  if (instruction === null || !hasMarkerBlock(instruction, NAME)) {
    parts.push(`${instructionFile} (no ${NAME} marker block)`);
  }
  for (const [path] of SCRIPTS) {
    if ((await ctx.readFile(path)) === null) parts.push(path);
  }
  return parts;
}

async function notBuilt(ctx: EvalCtx, parts: string[]): Promise<ResultRecord> {
  const message = `component not built: ${parts.join(", ")}; run Generate and apply first`;
  return {
    component: NAME,
    state: "not-established",
    observed: parts.map((part) => `missing: ${part}`),
    interpreted: [message],
    openQuestions: [],
    limit: limitFrom(ctx.cfg, LIMIT),
    evidencePaths: [],
    gap: message,
    ranAt: ctx.now().toISOString(),
    targetRevision: await targetRevision(ctx.cfg.repoPath, ctx.run),
  };
}

async function statusLine(ctx: EvalCtx): Promise<string> {
  try {
    return `status: ${(await ctx.adapter.status(ctx.cfg, ctx.run)).detail}`;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return `status: unavailable (${message})`;
  }
}

function nextAction(cfg: TargetConfig, timedOut: boolean): string {
  if (timedOut) {
    return (
      "Next permitted action: set the normal-operation probe in the app-owned config to a " +
      "command that finishes within the limit (the current one was killed before it ended), " +
      "then re-run readiness; do not modify the target."
    );
  }
  const logs =
    cfg.orchestration.adapter === "compose"
      ? `${cfg.containerEngine} compose logs <service>`
      : "no managed runtime: use the service's own logs";
  return (
    `Next permitted action: inspect the failing service's logs (${logs}) and re-run ` +
    "readiness after it recovers; do not modify the target."
  );
}

async function evaluate(ctx: EvalCtx): Promise<ResultRecord> {
  const parts = await missing(ctx);
  if (parts.length > 0) return notBuilt(ctx, parts);
  const probes = await runReadiness(ctx);
  const state = classifyReadiness(probes);
  const gap = gapProbe(state, probes);
  const blocked = state === "blocked";
  const observed = probes.map(observedLine);
  const interpreted = interpretation(state, probes, gap);
  const timedOut = gap?.timedOut === true;
  if (blocked) {
    observed.push(await statusLine(ctx));
    interpreted.push(nextAction(ctx.cfg, timedOut));
  }
  return {
    component: NAME,
    state,
    observed,
    interpreted,
    openQuestions: openQuestions(state, ctx.cfg, timedOut),
    limit: limitFrom(ctx.cfg, blocked ? BLOCKED_LIMIT : LIMIT),
    evidencePaths: [],
    gap: gap === undefined ? null : gapText(gap),
    ranAt: ctx.now().toISOString(),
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
export const localValidation: Component = {
  name: NAME,
  title: "Local Validation",
  dependsOn: [],
  evidenceFile: SETUP_RECORD,
  describe,
  missing,
  plan,
  evaluate,
  decisions,
  proposeSettings,
  propose,
};
