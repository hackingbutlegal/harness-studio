import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runSummaryLine, writeRunRecords } from "@/lib/agent/record";
import type { AgentRunResult } from "@/lib/agent/types";

let workDir: string;

beforeEach(async () => {
  workDir = await mkdtemp(join(tmpdir(), "run-record-"));
});

afterEach(async () => {
  await rm(workDir, { recursive: true, force: true });
});

function result(overrides: Partial<AgentRunResult> = {}): AgentRunResult {
  return {
    runId: "run-1",
    purpose: "telemetry-check",
    taskType: "harness-check",
    startedAt: "2026-10-27T10:00:00.000Z",
    endedAt: "2026-10-27T10:00:05.000Z",
    outcome: "success",
    subtype: "success",
    sessionId: "sess-1",
    claudeVersion: "2.1.312",
    modelRequested: "haiku",
    models: ["claude-haiku-5-5"],
    costUsd: 0.003,
    turns: 2,
    usage: { input: 1, output: 2, cacheRead: 3, cacheCreation: 4 },
    toolCalls: [
      {
        toolUseId: "toolu_1",
        name: "Bash",
        input: { command: "echo secret" },
        model: "claude-haiku-5-5",
      },
    ],
    toolResults: [],
    hooks: [],
    permissionDenials: [],
    resultText: "done",
    structuredOutput: null,
    streamPath: null,
    ledgerPath: null,
    stderr: "",
    ...overrides,
  };
}

describe("runSummaryLine", () => {
  it("names the run, its models and tool calls without tool inputs", () => {
    expect(runSummaryLine(result())).toEqual({
      event: "RunSummary",
      run_id: "run-1",
      purpose: "telemetry-check",
      task_type: "harness-check",
      started_at: "2026-10-27T10:00:00.000Z",
      ended_at: "2026-10-27T10:00:05.000Z",
      outcome: "success",
      model_requested: "haiku",
      models: ["claude-haiku-5-5"],
      cost_usd: 0.003,
      turns: 2,
      session_id: "sess-1",
      tool_calls: [{ tool_use_id: "toolu_1", tool_name: "Bash", model: "claude-haiku-5-5" }],
    });
  });
});

describe("writeRunRecords", () => {
  it("writes the stream and appends one ledger line per run", async () => {
    const first = await writeRunRecords(workDir, result(), ['{"type":"a"}', '{"type":"b"}']);
    await writeRunRecords(workDir, result({ runId: "run-2" }), []);

    expect(first).toEqual({
      streamPath: join(workDir, "agent-runs", "run-1.jsonl"),
      ledgerPath: join(workDir, "telemetry", "ledger.jsonl"),
    });
    expect(await readFile(first.streamPath, "utf8")).toBe('{"type":"a"}\n{"type":"b"}\n');
    const ledger = (await readFile(first.ledgerPath, "utf8")).trim().split("\n");
    expect(ledger.map((line) => JSON.parse(line).run_id)).toEqual(["run-1", "run-2"]);
  });

  it.each(["../escape", "", "a/b", "-leading", "x".repeat(65)])(
    "refuses run id %j",
    async (runId) => {
      await expect(writeRunRecords(workDir, result({ runId }), [])).rejects.toThrow(
        "invalid run id",
      );
    },
  );

  it("refuses to write the ledger through a symlink", async () => {
    const outside = join(workDir, "outside.jsonl");
    await writeFile(outside, "");
    await mkdir(join(workDir, "telemetry"));
    await symlink(outside, join(workDir, "telemetry", "ledger.jsonl"));
    await expect(writeRunRecords(workDir, result(), [])).rejects.toThrow(
      "Refusing to write through symlink",
    );
    expect(await readFile(outside, "utf8")).toBe("");
  });

  it("refuses a symlinked evidence directory", async () => {
    const outside = await mkdtemp(join(tmpdir(), "run-record-outside-"));
    try {
      await symlink(outside, join(workDir, "agent-runs"));
      await expect(writeRunRecords(workDir, result(), ["x"])).rejects.toThrow("symlink");
      await expect(readFile(join(outside, "run-1.jsonl"), "utf8")).rejects.toThrow("ENOENT");
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("refuses to write the stream through a symlink", async () => {
    const outside = join(workDir, "outside.jsonl");
    await writeFile(outside, "original");
    await mkdir(join(workDir, "agent-runs"));
    await symlink(outside, join(workDir, "agent-runs", "run-1.jsonl"));
    await expect(writeRunRecords(workDir, result(), ["x"])).rejects.toThrow("symlink");
    expect(await readFile(outside, "utf8")).toBe("original");
  });
});
