import { join } from "node:path";

import type { AgentRunResult } from "@/lib/agent/types";
import {
  answerFromLedger,
  countLines,
  coverage,
  parseNewLines,
  type Coverage,
  type LedgerLine,
} from "@/lib/components/telemetry/ledger";
import { wantedHooks } from "@/lib/components/telemetry/generate";
import { LIMIT, notEstablished, truncate, type Outcome } from "@/lib/components/telemetry/outcome";
import { LEDGER_PATH } from "@/lib/components/telemetry/script";
import type { Settings } from "@/lib/components/telemetry/settings";
import type { EvalCtx } from "@/lib/components/types";
import { mergeHooks } from "@/lib/generation/hooks-file";

const PROMPT =
  "Use the Bash tool to run `echo telemetry-one`, then use the Bash tool again to run " +
  "`echo telemetry-two`. Then reply with the single word: done.";
const RAW_LINES_WORK = "telemetry/check.new-lines.jsonl";
const CHECK_WORK = "telemetry/check.json";
const BUDGET_USD = 0.25;
const RUN_TIMEOUT_MS = 120_000;

/** The inline settings the check passes: exactly the generated hook entries, one echo allowed. */
export function checkSettings(settings: Settings): Record<string, unknown> {
  return {
    permissions: { allow: ["Bash(echo:*)"] },
    hooks: mergeHooks({}, wantedHooks(settings.events))["hooks"],
  };
}

async function readLedger(ctx: EvalCtx): Promise<string | null> {
  return ctx.readFile(LEDGER_PATH);
}

function streamHookLines(result: AgentRunResult): { seen: number; failed: number; line: string } {
  const posted = result.hooks.filter((hook) => hook.event === "PostToolUse");
  const failed = posted.filter((hook) => hook.exitCode !== 0).length;
  const line =
    `stream hook events: ${result.hooks.length} total, ${posted.length} PostToolUse ` +
    `(${failed} with a non-zero exit)`;
  return { seen: posted.length, failed, line };
}

function streamProblems(result: AgentRunResult): string[] {
  const stream = streamHookLines(result);
  const list: string[] = [];
  if (stream.seen < result.toolCalls.length) {
    list.push(
      `the stream shows ${stream.seen} PostToolUse hook event(s) for ${result.toolCalls.length} ` +
        "tool call(s)",
    );
  }
  if (stream.failed > 0) list.push(`${stream.failed} PostToolUse hook(s) exited non-zero`);
  return list;
}

function summaryProblem(result: AgentRunResult, summary: LedgerLine | undefined): string[] {
  if (summary === undefined) return [`no RunSummary ledger line for run ${result.runId}`];
  const models = summary["models"];
  const same = JSON.stringify(models) === JSON.stringify(result.models);
  if (same && result.models.length > 0) return [];
  return [
    `the RunSummary models ${JSON.stringify(models)} differ from the stream's ` +
      JSON.stringify(result.models),
  ];
}

function problems(result: AgentRunResult, found: Coverage, settings: Settings): string[] {
  const list = streamProblems(result);
  if (found.missingPost.length > 0) {
    list.push(`no PostToolUse ledger line for tool_use_id ${found.missingPost.join(", ")}`);
  }
  if (settings.events.includes("PreToolUse") && found.preCount !== found.postCount) {
    list.push(
      `${found.preCount} PreToolUse ledger line(s) but ${found.postCount} PostToolUse for the ` +
        "run's tool calls",
    );
  }
  return [...list, ...summaryProblem(result, found.summary)];
}

function runRecord(result: AgentRunResult): string {
  const cost = result.costUsd === null ? "unknown" : `$${result.costUsd}`;
  const models = result.models.join(", ") || "(none reported)";
  return (
    `agent run ${result.runId}: outcome ${result.outcome}, models ${models}, cost ${cost}, ` +
    `${result.toolCalls.length} tool call(s); stream ${result.streamPath ?? "(not written)"}`
  );
}

type Written = { paths: string[]; failure: string | undefined };

async function saveEvidence(
  ctx: EvalCtx,
  raw: string[],
  record: Record<string, unknown>,
): Promise<Written> {
  const files: [string, string][] = [
    [RAW_LINES_WORK, raw.map((line) => `${line}\n`).join("")],
    [CHECK_WORK, `${JSON.stringify(record, null, 2)}\n`],
  ];
  const paths: string[] = [];
  for (const [rel, content] of files) {
    try {
      paths.push(await ctx.writeWorkFile(rel, content));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { paths, failure: `could not write .work/${rel}: ${truncate(message)}` };
    }
  }
  return { paths, failure: undefined };
}

type Run = {
  result: AgentRunResult;
  before: number;
  after: number;
  lines: LedgerLine[];
  raw: string[];
  malformed: number;
};

async function runAgent(ctx: EvalCtx, settings: Settings): Promise<Run | string> {
  const { repoPath } = ctx.cfg;
  const before = countLines(await readLedger(ctx));
  let result: AgentRunResult;
  try {
    result = await ctx.agent.run({
      purpose: "telemetry-check",
      taskType: "harness-check",
      cwd: repoPath,
      workDir: join(repoPath, ".work"),
      prompt: PROMPT,
      model: ctx.agent.modelFor("harness-check"),
      maxBudgetUsd: BUDGET_USD,
      tools: ["Bash"],
      permissionMode: "dontAsk",
      settings: checkSettings(settings),
      timeoutMs: RUN_TIMEOUT_MS,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return `the agent run did not start: ${truncate(message)}`;
  }
  const text = await readLedger(ctx);
  return { result, before, after: countLines(text), ...parseNewLines(text, before) };
}

function verdict(run: Run, settings: Settings, found: Coverage): Pick<Outcome, "state" | "gap"> {
  const list = problems(run.result, found, settings);
  if (list.length === 0) return { state: "established", gap: null };
  return {
    state: "blocked",
    gap: `hooks ran but the ledger is incomplete: ${list.join("; ")}; fix the hook and run again`,
  };
}

function unobservedReason(result: AgentRunResult): string | undefined {
  if (result.outcome === "success") {
    return result.toolCalls.length === 0
      ? "the agent made no tool call, so there is nothing to cover"
      : undefined;
  }
  const detail = result.stderr === "" ? "" : `: ${truncate(result.stderr)}`;
  return `the run ended ${result.outcome}${detail}`;
}

/** What the deterministic steps before the agent run observed and wrote. */
export type Prior = { observed: string[]; evidencePaths: string[]; redactionSample: string };

/**
 * Runs the agent under the generated hooks and compares the stream with the ledger.
 *
 * Returns:
 *   `established` when every tool_use id has a PostToolUse line, Pre and Post counts match,
 *   a RunSummary with the stream's models exists and the stream shows the hooks; `blocked`
 *   with the missing ids otherwise; `not-established` when the run could not observe (it
 *   did not start, did not succeed or made no tool call, or evidence could not be saved).
 */
export async function agentCheck(ctx: EvalCtx, settings: Settings, prior: Prior): Promise<Outcome> {
  const { observed, evidencePaths } = prior;
  const run = await runAgent(ctx, settings);
  if (typeof run === "string") return notEstablished([...observed, run], run, evidencePaths);
  const { result } = run;
  observed.push(runRecord(result), `ledger lines: ${run.before} before, ${run.after} after`);
  const unobserved = unobservedReason(result);
  if (unobserved !== undefined) {
    return notEstablished(observed, `${unobserved}; the ledger was not compared`, evidencePaths);
  }
  const found = coverage(run.lines, result);
  const stream = streamHookLines(result);
  observed.push(
    stream.line,
    `ledger events written during the run: ${JSON.stringify(found.eventCounts)}` +
      (run.malformed === 0 ? "" : `; ${run.malformed} line(s) were not JSON objects`),
    `tool_use ids: ${found.toolUseIds.join(", ")}; PostToolUse lines for them: ` +
      `${found.postCount}, PreToolUse: ${found.preCount}`,
  );
  const state = verdict(run, settings, found);
  const saved = await saveEvidence(ctx, run.raw, {
    runId: result.runId,
    redactionSample: prior.redactionSample,
    streamPath: result.streamPath,
    ledgerPath: result.ledgerPath,
    ledgerLinesBefore: run.before,
    ledgerLinesAfter: run.after,
    toolUseIds: found.toolUseIds,
    missingPostToolUse: found.missingPost,
    preToolUseLines: found.preCount,
    postToolUseLines: found.postCount,
    eventCounts: found.eventCounts,
    streamHookEvents: result.hooks.length,
    runSummary: found.summary ?? null,
    state: state.state,
    gap: state.gap,
  });
  const paths = [...evidencePaths, ...saved.paths];
  if (saved.failure !== undefined) {
    observed.push(saved.failure);
    return notEstablished(observed, `${saved.failure}; the evidence is incomplete`, paths);
  }
  return {
    ...state,
    observed,
    interpreted: answerFromLedger(run.lines, found.summary).map(
      (line) => `from the ledger: ${line}`,
    ),
    openQuestions: [
      "does the repo's own settings file load these hooks in a normal session, not only inline?",
      "which events does the ledger miss that a later question will need?",
    ],
    limit: LIMIT,
    evidencePaths: paths,
  };
}
