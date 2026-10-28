import { join } from "node:path";

import { BadRequestError } from "@/lib/api/errors";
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
  evalArgs,
  PLUGIN_DIR,
  RESULT_FILE,
  scaffoldFiles,
} from "@/lib/components/skills/scaffold";
import { skillPath } from "@/lib/components/skills/skill";
import {
  missingConfigMessage,
  NAME,
  readSettings,
  type Settings,
} from "@/lib/components/skills/settings";
import type { EvalCtx } from "@/lib/components/types";
import { targetRevision, type RunResult } from "@/lib/evidence/git";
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

type Run = { args: string[]; result: RunResult };

function runLines(run: Run): string[] {
  const { args, result } = run;
  const lines = [truncate(`claude ${args.join(" ")}`), `exit code ${result.code}`];
  const stderr = result.stderr.trim();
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

function exitReason(code: number): string {
  return code === 2
    ? "claude plugin eval stopped at the cost ceiling (exit 2) before both cases ran"
    : `claude plugin eval failed (exit ${code}) before it scored both cases`;
}

function interpretRun(run: Run, text: string): Outcome {
  const read = readResult(text);
  const partial = "result" in read ? read.result : undefined;
  if (run.result.code >= 2) return blockedOutcome(run, exitReason(run.result.code), partial);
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

async function driftedPaths(ctx: EvalCtx): Promise<string[] | string> {
  try {
    const plan = await buildPlan(ctx);
    return plan.changes.filter((c) => c.before !== c.after).map((c) => c.path);
  } catch (error) {
    if (error instanceof BadRequestError) return `settings refused: ${error.message}`;
    throw error;
  }
}

async function summarize(ctx: EvalCtx, settings: Settings, run: Run, outcome: Outcome) {
  const summary = {
    skill: settings.name,
    state: outcome.state,
    argv: run.args,
    exitCode: run.result.code,
    stderr: run.result.stderr.slice(0, 4000),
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
  const args = evalArgs(
    settings,
    { plugin: join(workDir, PLUGIN_DIR), result: resultPath },
    ctx.agent.modelFor("harness-check"),
  );
  const result = await ctx.run("claude", args, {
    cwd: join(workDir, "skills-eval"),
    timeoutMs: EVAL_TIMEOUT_MS,
  });
  const run = { args, result };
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
  if (typeof drift === "string") return finish(ctx, notEstablished([drift], drift));
  if (drift.length > 0) return finish(ctx, drifted(drift));
  const availability = await ctx.agent.availability();
  if (!availability.available) {
    const reason = `Claude Code is unavailable: ${availability.reason ?? "no reason given"}`;
    return finish(ctx, notEstablished([reason], reason));
  }
  const skill = (await ctx.readFile(skillPath(settings))) ?? "";
  return finish(ctx, await runEval(ctx, settings, skill));
}
