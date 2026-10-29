/**
 * The baseline capture job: snapshot the harness inventory, run the survey in safe mode and
 * read-only, then preserve the request, the response and every tool call under
 * `.work/baseline/`, whatever the run's outcome.
 */
import { join } from "node:path";

import type { HandlerDeps } from "@/lib/api/handlers";
import type { AgentHost } from "@/lib/agent/policy";
import { APP_TASK_TYPES } from "@/lib/agent/policy";
import type { AgentRunRequest, AgentRunResult, ModelAlias, SettingsJson } from "@/lib/agent/types";
import { snapshotInventory } from "@/lib/baseline/inventory";
import {
  BASELINE_DIR,
  BASELINE_FILE,
  HASH_KEYS,
  serializeRecord,
  type BaselineRecord,
  type RecordedToolCall,
} from "@/lib/baseline/record";
import { renderResponse, SURVEY_SCHEMA, SURVEY_TOOLS, surveyPrompt } from "@/lib/baseline/survey";
import { listComponents } from "@/lib/components/registry";
import type { TargetConfig } from "@/lib/config/target-config";
import { targetRevision } from "@/lib/evidence/git";
import { sha256 } from "@/lib/generation/apply";
import type { JobFn } from "@/lib/jobs/job-runner";

/** Wall-clock bound on one survey run; the budget usually ends it first. */
const SURVEY_TIMEOUT_MS = 10 * 60 * 1000;

export interface SurveyRun {
  prompt: string;
  model: ModelAlias;
  maxBudgetUsd: number;
  /** True for the baseline (no settings hooks or skills), false for the comparison. */
  safeMode: boolean;
  settings?: SettingsJson;
}

/** The request both runs share; only `safeMode` and `settings` differ between them. */
export function surveyRequest(cfg: TargetConfig, run: SurveyRun): AgentRunRequest {
  return {
    purpose: run.safeMode ? "baseline" : "baseline-compare",
    taskType: APP_TASK_TYPES.baselineSurvey,
    cwd: cfg.repoPath,
    workDir: join(cfg.studioPath, ".work"),
    prompt: run.prompt,
    model: run.model,
    maxBudgetUsd: run.maxBudgetUsd,
    tools: [...SURVEY_TOOLS],
    permissionMode: "dontAsk",
    safeMode: run.safeMode,
    restricted: true,
    jsonSchema: SURVEY_SCHEMA,
    timeoutMs: SURVEY_TIMEOUT_MS,
    ...(run.settings === undefined ? {} : { settings: run.settings }),
  };
}

/** Turns raw stream lines into short job events: one per tool call. */
export function progressFrom(emit: (message: string) => void): (line: string) => void {
  return (line) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return;
    }
    const message = (parsed as { type?: unknown; message?: { content?: unknown } } | null) ?? {};
    if (message.type !== "assistant" || !Array.isArray(message.message?.content)) return;
    for (const part of message.message.content as { type?: unknown; name?: unknown }[]) {
      if (part.type === "tool_use") emit(`tool call: ${String(part.name)}`);
    }
  };
}

export function recordedCalls(result: AgentRunResult): RecordedToolCall[] {
  return result.toolCalls.map((call) => ({
    tool_use_id: call.toolUseId,
    name: call.name,
    input: call.input,
  }));
}

/** Writes a studio file under `.work/baseline/`, creating the directory without symlinks. */
export async function writeBaselineFile(
  deps: HandlerDeps,
  cfg: TargetConfig,
  rel: string,
  content: string,
): Promise<void> {
  await deps.ensureRepoDir(cfg.studioPath, BASELINE_DIR);
  await deps.assertNoSymlinkParts(cfg.studioPath, rel);
  await deps.writeRepoFile(cfg.studioPath, rel, content);
}

async function preserve(deps: HandlerDeps, cfg: TargetConfig, record: BaselineRecord) {
  const lines = record.tool_calls.map((call) => `${JSON.stringify(call)}\n`).join("");
  await writeBaselineFile(deps, cfg, `${BASELINE_DIR}/prompt.md`, `${record.prompt}\n`);
  await writeBaselineFile(
    deps,
    cfg,
    `${BASELINE_DIR}/response.md`,
    renderResponse(record.structured_output, record.result_text),
  );
  await writeBaselineFile(deps, cfg, `${BASELINE_DIR}/tool-calls.jsonl`, lines);
  const text = serializeRecord(record);
  await writeBaselineFile(deps, cfg, BASELINE_FILE, text);
  await deps.writeResultHash(cfg.id, HASH_KEYS.baseline, sha256(text));
}

/**
 * Builds the capture job.
 *
 * Args:
 *   deps: Handler dependencies; files go through the repo-confined writers.
 *   cfg: The target.
 *   host: The agent host bound to the target's model policy.
 *   run: Model and budget, already checked against the policy and the limit.
 *
 * Returns:
 *   A job that preserves the baseline even when the run does not succeed; such a record is
 *   marked `complete: false`.
 */
export function captureJob(
  deps: HandlerDeps,
  cfg: TargetConfig,
  host: AgentHost,
  run: { model: ModelAlias; maxBudgetUsd: number },
): JobFn {
  return async (emit, signal) => {
    emit("snapshotting the harness inventory (file presence only)");
    const io = {
      readFile: (rel: string) => deps.readRepoFile(cfg.studioPath, rel),
      readTarget: (rel: string) => deps.readRepoFile(cfg.repoPath, rel),
      listDir: (rel: string) => deps.listDir(cfg.studioPath, rel),
    };
    const inventory = await snapshotInventory(cfg, io, listComponents());
    const revision = await targetRevision(cfg.repoPath, deps.run);
    const prompt = surveyPrompt(cfg.task);
    emit(`running the baseline survey with ${run.model}, budget $${run.maxBudgetUsd}`);
    const request = surveyRequest(cfg, { prompt, ...run, safeMode: true });
    const result = await host.run(request, { signal, onLine: progressFrom(emit) });
    emit(`run ended: ${result.outcome}, ${result.toolCalls.length} tool calls`);
    await preserve(deps, cfg, {
      captured_at: deps.now().toISOString(),
      target_revision: revision,
      task: cfg.task,
      model_requested: run.model,
      max_budget_usd: run.maxBudgetUsd,
      tools: [...request.tools],
      models: result.models,
      cost_usd: result.costUsd,
      turns: result.turns,
      tool_calls: recordedCalls(result),
      outcome: result.outcome,
      complete: result.outcome === "success",
      inventory,
      prompt,
      structured_output: result.structuredOutput ?? null,
      result_text: result.resultText,
      stream_path: result.streamPath,
    });
    emit(`baseline preserved at ${BASELINE_FILE}`);
  };
}
