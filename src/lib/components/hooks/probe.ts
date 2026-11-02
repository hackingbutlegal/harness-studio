import type { AgentRunResult, SettingsJson } from "@/lib/agent/types";
import { wantedHook } from "@/lib/components/hooks/script";
import { NAME, type Settings } from "@/lib/components/hooks/settings";
import type { EvalCtx } from "@/lib/components/types";
import { harnessRunDirs } from "@/lib/config/studio";
import type { ResultRecord } from "@/lib/evidence/record";
import { mergeHooks } from "@/lib/generation/hooks-file";

export type Outcome = Omit<ResultRecord, "component" | "ranAt" | "targetRevision">;

const MAX_OUTPUT_CHARS = 500;
const MAX_BUDGET_USD = 0.25;
const RUN_TIMEOUT_MS = 120_000;

/** Cuts untrusted text to the length one `observed` item may have. */
export function truncate(text: string): string {
  return text.length <= MAX_OUTPUT_CHARS ? text : `${text.slice(0, MAX_OUTPUT_CHARS)}...`;
}

/** The outcome for a check that could not observe the condition. */
export function notEstablished(observed: string[], reason: string, limit: string): Outcome {
  return {
    state: "not-established",
    observed,
    interpreted: [reason],
    openQuestions: [],
    limit,
    evidencePaths: [],
    gap: reason,
  };
}

/** One line describing how a run ended, for the cases where nothing relevant happened. */
export function runSummary(run: AgentRunResult): string {
  const calls = run.toolCalls.map((call) => `${call.name} ${JSON.stringify(call.input)}`);
  const did = calls.length === 0 ? "made no tool call" : `called ${calls.join("; ")}`;
  const stderr = run.stderr.trim() === "" ? "" : `; stderr: ${run.stderr.trim()}`;
  const text = run.resultText === null ? "" : `; replied: ${run.resultText}`;
  return truncate(
    `run ended ${run.outcome} (${run.subtype ?? "no subtype"}) and ${did}${text}${stderr}`,
  );
}

/**
 * Inline settings for the run: the generated hook entry, the same command a repo's hooks file
 * holds, and the permission that lets the probe command run so the hook is what decides.
 */
export function runSettings(settings: Settings, allow: string): SettingsJson {
  return { ...mergeHooks({}, [wantedHook(settings)]), permissions: { allow: [allow] } };
}

/**
 * Runs one governed Claude Code session for the check, from the studio folder.
 *
 * Args:
 *   ctx: The evaluation context.
 *   prompt: What the agent is asked to do.
 *   settings: Inline settings: the hook entry and the permission the probe needs.
 *   tools: Built-in tools the run may use; `Bash` alone when omitted.
 */
export function runProbe(
  ctx: EvalCtx,
  prompt: string,
  settings: SettingsJson,
  tools: readonly string[] = ["Bash"],
): Promise<AgentRunResult> {
  const taskType = "harness-check";
  return ctx.agent.run({
    purpose: `${NAME}-check`,
    taskType,
    ...harnessRunDirs(ctx.cfg),
    prompt,
    model: ctx.agent.modelFor(taskType),
    maxBudgetUsd: MAX_BUDGET_USD,
    tools,
    permissionMode: "dontAsk",
    settings,
    timeoutMs: RUN_TIMEOUT_MS,
  });
}

/** The command a Bash tool call ran, or an empty string for any other input shape. */
export function commandOf(input: unknown): string {
  if (typeof input !== "object" || input === null) return "";
  const command = (input as Record<string, unknown>)["command"];
  return typeof command === "string" ? command : "";
}

/**
 * Saves the raw observations as `.work/hooks/check-<job>.json` and adds it, with the run's
 * stream, to the outcome's evidence paths. A write that fails turns the outcome into
 * not-established, because the evidence the record points at would not exist.
 */
export async function withEvidence(
  ctx: EvalCtx,
  job: Settings["job"],
  doc: Record<string, unknown>,
  outcome: Outcome,
  run: AgentRunResult,
): Promise<Outcome> {
  const rel = `hooks/check-${job}.json`;
  try {
    const path = await ctx.writeWorkFile(rel, `${JSON.stringify(doc, null, 2)}\n`);
    const stream = run.streamPath === null ? [] : [run.streamPath];
    return { ...outcome, evidencePaths: [path, ...stream] };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const reason = `could not write .work/${rel}: ${truncate(message)}; fix that path and run again`;
    return notEstablished([...outcome.observed, reason], reason, outcome.limit);
  }
}

/** The raw facts every check saves from a run. */
export function runFacts(run: AgentRunResult): Record<string, unknown> {
  return {
    outcome: run.outcome,
    subtype: run.subtype,
    models: run.models,
    costUsd: run.costUsd,
    hooks: run.hooks,
    toolCalls: run.toolCalls,
    toolResults: run.toolResults,
    permissionDenials: run.permissionDenials,
    resultText: run.resultText,
    streamPath: run.streamPath,
  };
}
