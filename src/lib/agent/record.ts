/**
 * Writes what a run leaves behind: the raw stream under `.work/agent-runs/` and one
 * `RunSummary` line appended to the telemetry ledger. Shared by the real runner and the test
 * double so both leave identical evidence.
 */
import { appendFile, lstat, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";

import {
  AGENT_RUNS_DIR,
  LEDGER_FILE,
  type AgentRunResult,
  type RunSummaryLine,
} from "@/lib/agent/types";
import { writeFileAtomic } from "@/lib/fs/atomic";

const RUN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

async function refuseSymlink(path: string): Promise<void> {
  try {
    const stats = await lstat(path);
    if (stats.isSymbolicLink()) {
      throw new Error(`Refusing to write through symlink ${path}`);
    }
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
    throw error;
  }
}

/** Builds the ledger line for a finished run. */
export function runSummaryLine(result: AgentRunResult): RunSummaryLine {
  return {
    event: "RunSummary",
    run_id: result.runId,
    purpose: result.purpose,
    task_type: result.taskType,
    started_at: result.startedAt,
    ended_at: result.endedAt,
    outcome: result.outcome,
    model_requested: result.modelRequested,
    models: result.models,
    cost_usd: result.costUsd,
    turns: result.turns,
    session_id: result.sessionId,
    tool_calls: result.toolCalls.map((call) => ({
      tool_use_id: call.toolUseId,
      tool_name: call.name,
      model: call.model,
    })),
  };
}

/**
 * Writes `<workDir>/agent-runs/<runId>.jsonl` (the raw stream) and appends the run summary to
 * `<workDir>/telemetry/ledger.jsonl`, creating directories as needed. A symlink at either file
 * or at its directory is refused, so a repo cannot redirect evidence outside `.work/`.
 *
 * Returns:
 *   The absolute stream and ledger paths.
 *
 * Throws:
 *   Error when `runId` is not a slug or a path to write (or its directory) is a symlink.
 */
export async function writeRunRecords(
  workDir: string,
  result: AgentRunResult,
  rawLines: readonly string[],
): Promise<{ streamPath: string; ledgerPath: string }> {
  if (!RUN_ID_PATTERN.test(result.runId)) {
    throw new Error(`invalid run id ${JSON.stringify(result.runId)}: expected a slug`);
  }
  const streamPath = join(workDir, AGENT_RUNS_DIR, `${result.runId}.jsonl`);
  const ledgerPath = join(workDir, LEDGER_FILE);
  const paths = [dirname(streamPath), streamPath, dirname(ledgerPath), ledgerPath];
  await Promise.all(paths.map(refuseSymlink));
  await writeFileAtomic(streamPath, rawLines.map((line) => `${line}\n`).join(""));
  await mkdir(dirname(ledgerPath), { recursive: true });
  await appendFile(ledgerPath, `${JSON.stringify(runSummaryLine(result))}\n`, "utf8");
  return { streamPath, ledgerPath };
}
