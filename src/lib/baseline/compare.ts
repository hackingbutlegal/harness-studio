/**
 * The controlled change: the baseline's exact survey re-run with the harness loaded from the
 * studio folder (not safe mode, the studio's hooks file as settings, the studio folder as the
 * working directory with the repo added), still read-only, then a record of what differed.
 */
import { isAbsolute, relative, sep } from "node:path";

import type { HandlerDeps } from "@/lib/api/handlers";
import type { AgentHost } from "@/lib/agent/policy";
import type { AgentRunResult, SettingsJson } from "@/lib/agent/types";
import {
  progressFrom,
  recordedCalls,
  surveyRequest,
  writeBaselineFile,
} from "@/lib/baseline/capture";
import {
  comparisonFile,
  HASH_KEYS,
  serializeRecord,
  type BaselineRecord,
  type ComparisonRecord,
} from "@/lib/baseline/record";
import { diffFields } from "@/lib/baseline/survey";
import { harnessRunDirs } from "@/lib/config/studio";
import type { TargetConfig } from "@/lib/config/target-config";
import { targetRevision } from "@/lib/evidence/git";
import { sha256 } from "@/lib/generation/apply";
import { hooksProblem, parseSettings } from "@/lib/generation/hooks-file";
import type { JobFn } from "@/lib/jobs/job-runner";

/**
 * The settings for the harnessed run: only the `hooks` key of the repo's hooks file, when it
 * parses and validates. Other keys (an API key helper, a status line, env) are not part of
 * the harness under comparison, and some of them run commands.
 */
export function harnessSettings(
  text: string | null,
  path: string,
): { settings?: SettingsJson; used: string } {
  if (text === null) return { used: `none: ${path} does not exist` };
  let parsed: SettingsJson;
  try {
    parsed = parseSettings(text);
  } catch (error) {
    return { used: `none: ${path} is unreadable (${(error as Error).message})` };
  }
  const problem = hooksProblem(parsed);
  if (problem !== null) return { used: `none: the hooks in ${path} are invalid (${problem})` };
  if (parsed["hooks"] === undefined) return { used: `none: ${path} configures no hooks` };
  return { settings: { hooks: parsed["hooks"] }, used: `the hooks from ${path}` };
}

/**
 * Paths the run's tool calls read or searched, relative to `root`: the studio folder, which
 * is the run's working directory and where `threads/index.md` and `scripts/` live.
 */
export function pathsRead(root: string, result: AgentRunResult): string[] {
  const paths = new Set<string>();
  for (const call of result.toolCalls) {
    const input = (call.input ?? {}) as Record<string, unknown>;
    for (const value of [input["file_path"], input["path"]]) {
      if (typeof value !== "string" || value === "") continue;
      const rel = isAbsolute(value) ? relative(root, value) : value;
      paths.add(rel.split(sep).join("/").replace(/^\.\//, ""));
    }
  }
  return [...paths];
}

function comparisonRecord(
  baseline: BaselineRecord,
  result: AgentRunResult,
  meta: { comparedAt: string; revision: string; used: string; studioPath: string },
): ComparisonRecord {
  const read = pathsRead(meta.studioPath, result);
  return {
    compared_at: meta.comparedAt,
    target_revision: meta.revision,
    baseline_captured_at: baseline.captured_at,
    baseline_revision: baseline.target_revision,
    model_requested: baseline.model_requested,
    max_budget_usd: baseline.max_budget_usd,
    settings_used: meta.used,
    baseline_run: {
      outcome: baseline.outcome,
      models: baseline.models,
      cost_usd: baseline.cost_usd,
      turns: baseline.turns,
      tool_calls: baseline.tool_calls,
    },
    harnessed_run: {
      outcome: result.outcome,
      models: result.models,
      cost_usd: result.costUsd,
      turns: result.turns,
      tool_calls: recordedCalls(result),
      hooks: result.hooks.map((hook) => ({
        hook_name: hook.hookName,
        event: hook.event,
        exit_code: hook.exitCode,
        outcome: hook.outcome,
      })),
      stream_path: result.streamPath,
      structured_output: result.structuredOutput ?? null,
      result_text: result.resultText,
    },
    read_threads_index: read.includes("threads/index.md"),
    read_scripts: read.filter((p) => p.startsWith("scripts/")),
    field_diff: diffFields(baseline.structured_output, result.structuredOutput),
  };
}

/**
 * Builds the comparison job against a verified, complete baseline.
 *
 * Returns:
 *   A job that writes `.work/baseline/comparison-<timestamp>.json` and records its hash.
 */
export function compareJob(
  deps: HandlerDeps,
  cfg: TargetConfig,
  host: AgentHost,
  baseline: BaselineRecord,
): JobFn {
  return async (emit, signal) => {
    const hooksText = await deps.readRepoFile(cfg.studioPath, cfg.hooksFile);
    const { settings, used } = harnessSettings(hooksText, cfg.hooksFile);
    emit(`re-running the baseline survey with ${baseline.model_requested}; settings: ${used}`);
    const request = {
      ...surveyRequest(cfg, {
        prompt: baseline.prompt,
        model: baseline.model_requested,
        maxBudgetUsd: baseline.max_budget_usd,
        safeMode: false,
        ...(settings === undefined ? {} : { settings }),
      }),
      ...harnessRunDirs(cfg),
    };
    const result = await host.run(request, { signal, onLine: progressFrom(emit) });
    emit(`run ended: ${result.outcome}, ${result.toolCalls.length} tool calls`);
    const comparedAt = deps.now().toISOString();
    const revision = await targetRevision(cfg.repoPath, deps.run);
    const record = comparisonRecord(baseline, result, {
      comparedAt,
      revision,
      used,
      studioPath: cfg.studioPath,
    });
    const text = serializeRecord(record);
    const rel = comparisonFile(comparedAt);
    await writeBaselineFile(deps, cfg, rel, text);
    await deps.writeResultHash(cfg.id, HASH_KEYS.comparison, sha256(text));
    emit(`comparison written to ${rel}`);
  };
}
