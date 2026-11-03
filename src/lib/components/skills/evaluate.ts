import { join } from "node:path";

import { SKILL_NAME } from "@/lib/components/skills/config";
import { buildPlan, missingParts } from "@/lib/components/skills/generate";
import {
  caseLines,
  judgeCases,
  parseEvalResult,
  type EvalResult,
  type ParsedEval,
  type Verdict,
} from "@/lib/components/skills/eval-result";
import {
  CHECK_FILE,
  PLUGIN_DIR,
  RESULT_FILE,
  scaffoldFiles,
} from "@/lib/components/skills/scaffold";
import { SKILL_PATH } from "@/lib/components/skills/skill";
import {
  missingConfigMessage,
  NAME,
  readSettings,
  type Settings,
} from "@/lib/components/skills/settings";
import type { EvalCtx } from "@/lib/components/types";
import { APP_TASK_TYPES } from "@/lib/agent/policy";
import type { PluginEvalResult } from "@/lib/agent/types";
import { targetRevision } from "@/lib/evidence/git";
import { limitFrom } from "@/lib/evidence/limit";
import type { ResultRecord } from "@/lib/evidence/record";

const MAX_OUTPUT_CHARS = 500;
const EVAL_TIMEOUT_MS = 600_000;
const NOTHING_RUN = "no eval was run, so nothing is claimed about when the skill triggers";
const LIMIT =
  "one run per case through claude plugin eval on a small model: it shows the Skill tool " +
  "fired on one request and not on one unrelated request, not that the procedure is followed " +
  "or that other phrasings trigger it";

type Outcome = Omit<ResultRecord, "component" | "ranAt" | "targetRevision">;

function truncate(text: string): string {
  return text.slice(0, MAX_OUTPUT_CHARS);
}

async function finish(ctx: EvalCtx, outcome: Outcome): Promise<ResultRecord> {
  return {
    component: NAME,
    ...outcome,
    limit: limitFrom(ctx.cfg, outcome.limit),
    ranAt: ctx.now().toISOString(),
    targetRevision: await targetRevision(ctx.cfg.repoPath, ctx.run),
  };
}

function notEstablished(observed: string[], reason: string): Outcome {
  return {
    state: "not-established",
    observed,
    interpreted: [reason],
    openQuestions: [],
    limit: NOTHING_RUN,
    evidencePaths: [],
    gap: reason,
  };
}

function drifted(paths: string[]): Outcome {
  return {
    state: "failed",
    observed: paths.map((path) => `${path} on disk differs from what plan generates now`),
    interpreted: [
      "a generated file was edited, or the config changed after it was applied; the skill was " +
        "not wrapped and no eval was run",
    ],
    openQuestions: ["was the file edited on purpose? if so, move the change into the config"],
    limit: "only file content was compared; no eval was run",
    evidencePaths: [],
    gap: `${paths.join(", ")} drifted from the generated content; regenerate and apply`,
  };
}

type Run = PluginEvalResult;

function exitLine(run: Run): string {
  if (run.timedOut) return `killed after ${EVAL_TIMEOUT_MS / 1000}s`;
  return run.exitCode === null ? "no exit code" : `exit code ${run.exitCode}`;
}

function runLines(run: Run): string[] {
  const lines = [truncate(`claude ${run.argv.join(" ")}`), exitLine(run)];
  const stderr = run.stderr.trim();
  if (stderr !== "") lines.push(truncate(`stderr: ${stderr}`));
  return lines;
}

function costLine(result: EvalResult): string {
  return `cost ${result.costUsd.toFixed(4)} USD, claude ${result.claudeVersion ?? "unknown"}`;
}

function verdictOutcome(verdict: Verdict, result: EvalResult, observed: string[]): Outcome {
  const lines = [...observed, ...caseLines(result), costLine(result)];
  const base = {
    observed: lines,
    openQuestions: ["does the agent follow the procedure once the skill is loaded?"],
    limit: LIMIT,
  };
  if (verdict.state === "established") {
    return {
      ...base,
      state: "established",
      interpreted: [
        "the Skill tool fired on the request meant to trigger the skill and did not fire on " +
          "the unrelated one",
      ],
      evidencePaths: [],
      gap: null,
    };
  }
  const reason = verdict.reason ?? "the cases did not score as required";
  const next =
    verdict.state === "failed"
      ? "sharpen the description or the two requests, regenerate, apply and evaluate again"
      : "fix the cause named in the observed lines and evaluate again";
  return {
    ...base,
    state: verdict.state,
    interpreted: [reason],
    evidencePaths: [],
    gap: `${reason}; ${next}`,
  };
}

function blockedOutcome(run: Run, reason: string, result?: EvalResult): Outcome {
  const observed = runLines(run);
  if (result !== undefined) observed.push(...caseLines(result), costLine(result));
  return {
    state: "blocked",
    observed,
    interpreted: [reason],
    openQuestions: [],
    limit: LIMIT,
    evidencePaths: [],
    gap: `${reason}; fix that and evaluate again`,
  };
}

function readResult(text: string): ParsedEval {
  if (text.trim() === "") return { error: "the result file is missing or empty" };
  return parseEvalResult(text);
}

/** Whether the eval ended before it could score both cases; exit 1 is a scored failure. */
function endedEarly(run: Run): boolean {
  return run.timedOut || run.exitCode === null || run.exitCode >= 2;
}

function exitReason(run: Run): string {
  if (run.timedOut) {
    return `claude plugin eval did not finish within ${EVAL_TIMEOUT_MS / 1000}s`;
  }
  if (run.exitCode === 2) {
    return "claude plugin eval stopped at the cost ceiling (exit 2) before both cases ran";
  }
  const exit = run.exitCode === null ? "without an exit code" : `exit ${run.exitCode}`;
  return `claude plugin eval failed (${exit}) before it scored both cases`;
}

function interpretRun(run: Run, text: string): Outcome {
  const read = readResult(text);
  const partial = "result" in read ? read.result : undefined;
  if (endedEarly(run)) return blockedOutcome(run, exitReason(run), partial);
  if ("error" in read) {
    const reason = `no usable eval result: ${read.error}`;
    return notEstablished([...runLines(run), truncate(read.error)], reason);
  }
  const { result } = read;
  if (result.partial) {
    const reason = `the eval was partial (${result.partialReason ?? "no reason given"})`;
    return blockedOutcome(run, reason, result);
  }
  return verdictOutcome(judgeCases(result), result, runLines(run));
}

async function driftedPaths(ctx: EvalCtx): Promise<string[]> {
  const plan = await buildPlan(ctx);
  return plan.changes.filter((c) => c.before !== c.after).map((c) => c.path);
}

async function summarize(ctx: EvalCtx, settings: Settings, run: Run, outcome: Outcome) {
  const summary = {
    skill: SKILL_NAME,
    state: outcome.state,
    argv: run.argv,
    exitCode: run.exitCode,
    timedOut: run.timedOut,
    stderr: run.stderr.slice(0, 4000),
    observed: outcome.observed,
    gap: outcome.gap,
  };
  return ctx.writeWorkFile(CHECK_FILE, `${JSON.stringify(summary, null, 2)}\n`);
}

async function runEval(ctx: EvalCtx, settings: Settings, skill: string): Promise<Outcome> {
  const workDir = join(ctx.cfg.studioPath, ".work");
  const written: string[] = [];
  for (const file of scaffoldFiles(settings, skill)) {
    written.push(await ctx.writeWorkFile(file.rel, file.content));
  }
  const resultPath = await ctx.writeWorkFile(RESULT_FILE, "");
  const taskType = APP_TASK_TYPES.harnessCheck;
  const run = await ctx.agent.pluginEval({
    taskType,
    pluginDir: join(workDir, PLUGIN_DIR),
    resultPath,
    cwd: join(workDir, "skills-eval"),
    runs: settings.runs,
    maxCostUsd: settings.maxCostUsd,
    model: ctx.agent.modelFor(taskType),
    timeoutMs: EVAL_TIMEOUT_MS,
  });
  const outcome = interpretRun(run, (await ctx.readFile(`.work/${RESULT_FILE}`)) ?? "");
  const checkPath = await summarize(ctx, settings, run, outcome);
  return { ...outcome, evidencePaths: [...written, resultPath, checkPath] };
}

/**
 * Evaluates Skills live with `claude plugin eval` over a throwaway plugin that wraps an
 * exact copy of the generated skill: one case that should trigger it, one that should not.
 *
 * Returns:
 *   `established` when both cases scored 1; `failed` when the skill missed the request meant
 *   to trigger it, fired on the unrelated one, or a generated file drifted from the plan;
 *   `blocked` when the eval stopped at the cost ceiling, was partial, or Claude errored;
 *   `not-established` when the component is not built or configured, Claude Code is
 *   unavailable, or the eval left no usable result.
 */
export async function evaluate(ctx: EvalCtx): Promise<ResultRecord> {
  const settings = readSettings(ctx.cfg);
  if (settings === undefined) {
    const message = missingConfigMessage(ctx.cfg);
    return finish(ctx, notEstablished([`no components["${NAME}"] config`], message));
  }
  const parts = await missingParts(ctx);
  if (parts.length > 0) {
    const message = `component not built: ${parts.join(", ")}; run Generate and apply first`;
    return finish(
      ctx,
      notEstablished(
        parts.map((part) => `missing: ${part}`),
        message,
      ),
    );
  }
  const drift = await driftedPaths(ctx);
  if (drift.length > 0) return finish(ctx, drifted(drift));
  const availability = await ctx.agent.availability();
  if (!availability.available) {
    const reason = `Claude Code is unavailable: ${availability.reason ?? "no reason given"}`;
    return finish(ctx, notEstablished([reason], reason));
  }
  const skill = (await ctx.readFile(SKILL_PATH)) ?? "";
  return finish(ctx, await runEval(ctx, settings, skill));
}
