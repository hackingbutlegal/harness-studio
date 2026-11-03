import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  buildArgv,
  buildPluginEvalArgv,
  createClaudeAvailability,
  createClaudeRunner,
  createPluginEval,
  type ChildLike,
  type ExecOptions,
  type ExecOutput,
  type SpawnFn,
} from "@/lib/agent/claude-runner";
import { SMOKE_STRUCTURED_STREAM } from "@/lib/agent/claude-runner.fixtures";
import type { AgentRunRequest, PluginEvalRequest } from "@/lib/agent/types";

let workDir: string;

beforeEach(async () => {
  workDir = await mkdtemp(join(tmpdir(), "claude-runner-"));
});

afterEach(async () => {
  await rm(workDir, { recursive: true, force: true });
});

function request(overrides: Partial<AgentRunRequest> = {}): AgentRunRequest {
  return {
    purpose: "hooks-check",
    taskType: "harness-check",
    cwd: "/repo",
    workDir,
    prompt: "Run echo hi with Bash, then reply done.",
    model: "haiku",
    maxBudgetUsd: 0.25,
    tools: ["Bash"],
    permissionMode: "dontAsk",
    ...overrides,
  };
}

const BASE_ARGV = [
  "-p",
  "Run echo hi with Bash, then reply done.",
  "--output-format",
  "stream-json",
  "--verbose",
  "--include-hook-events",
  "--strict-mcp-config",
  "--no-session-persistence",
  "--permission-prompts",
  "none",
  "--permission-mode",
  "dontAsk",
  "--model",
  "haiku",
  "--max-budget-usd",
  "0.25",
  "--tools",
  "Bash",
  "--setting-sources",
  "",
];

describe("buildArgv", () => {
  it("builds the fixed headless argv with no optional flags", () => {
    expect(buildArgv(request())).toEqual(BASE_ARGV);
  });

  it("joins tools with commas and passes an empty string for no tools", () => {
    expect(buildArgv(request({ tools: ["Bash", "Read"] }))).toContain("Bash,Read");
    const argv = buildArgv(request({ tools: [] }));
    expect(argv[argv.indexOf("--tools") + 1]).toBe("");
  });

  it("passes settings and the JSON schema inline as JSON strings", () => {
    const settings = { permissions: { allow: ["Bash(echo:*)"] } };
    const jsonSchema = { type: "object", properties: { word: { type: "string" } } };
    const argv = buildArgv(request({ settings, jsonSchema }));
    expect(argv.slice(BASE_ARGV.length)).toEqual([
      "--settings",
      JSON.stringify(settings),
      "--json-schema",
      JSON.stringify(jsonSchema),
    ]);
  });

  it("adds every optional flag in a fixed order", () => {
    const argv = buildArgv(
      request({
        settings: {},
        addDirs: ["/code/app"],
        safeMode: true,
        restricted: true,
        jsonSchema: {},
        appendSystemPrompt: "Be brief.",
        permissionMode: "plan",
        model: "sonnet",
      }),
    );
    expect(argv.slice(BASE_ARGV.length)).toEqual([
      "--settings",
      "{}",
      "--add-dir",
      "/code/app",
      "--safe-mode",
      "--restricted",
      "--json-schema",
      "{}",
      "--append-system-prompt",
      "Be brief.",
    ]);
    expect(argv[argv.indexOf("--permission-mode") + 1]).toBe("plan");
    expect(argv[argv.indexOf("--model") + 1]).toBe("sonnet");
  });

  it("omits flags set to false", () => {
    expect(buildArgv(request({ safeMode: false, restricted: false }))).toEqual(BASE_ARGV);
  });
});

const EXEC_OK: ExecOutput = {
  exitCode: 0,
  stdout: "",
  stderr: "",
  errorCode: null,
  timedOut: false,
};

describe("createClaudeAvailability", () => {
  const exec = (out: Partial<ExecOutput>) => {
    const calls: { argv: string[]; options: ExecOptions }[] = [];
    const check = createClaudeAvailability(async (command, args, options) => {
      calls.push({ argv: [command, ...args], options });
      return { ...EXEC_OK, ...out };
    });
    return { check, calls };
  };

  it("reports the semver from claude --version", async () => {
    const { check, calls } = exec({ stdout: "2.1.312 (Claude Code)\n" });
    expect(await check()).toEqual({ available: true, version: "2.1.312", reason: null });
    expect(calls).toEqual([{ argv: ["claude", "--version"], options: { timeoutMs: 10_000 } }]);
  });

  it("names a missing binary", async () => {
    const { check } = exec({ exitCode: null, errorCode: "ENOENT" });
    expect(await check()).toEqual({
      available: false,
      version: null,
      reason: expect.stringContaining("not on PATH"),
    });
  });

  it("includes stderr on a non-zero exit", async () => {
    const { check } = exec({ exitCode: 3, stderr: "config broken\n" });
    expect((await check()).reason).toBe("claude --version exited with code 3: config broken");
  });

  it("refuses output that does not start with a version", async () => {
    const { check } = exec({ stdout: "Claude Code, version unknown" });
    const result = await check();
    expect(result.available).toBe(false);
    expect(result.reason).toContain("printed no version");
  });

  it("reports a timeout", async () => {
    const { check } = exec({ exitCode: null, timedOut: true });
    expect((await check()).reason).toContain("did not answer within 10s");
  });
});

class FakeChild extends EventEmitter implements ChildLike {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  stdinEnded = false;
  signals: string[] = [];
  stdin = {
    end: () => {
      this.stdinEnded = true;
    },
  };

  kill(signal?: NodeJS.Signals): boolean {
    this.signals.push(signal ?? "SIGTERM");
    setImmediate(() => this.emit("close", null));
    return true;
  }

  /** Emits stdout in chunks of `size` bytes so lines split across chunks. */
  write(text: string, size = 7): void {
    const bytes = Buffer.from(text, "utf8");
    for (let at = 0; at < bytes.length; at += size) {
      this.stdout.emit("data", bytes.subarray(at, at + size));
    }
  }
}

interface Spawned {
  command: string;
  args: readonly string[];
  cwd: string;
  child: FakeChild;
}

/** A spawn double; `drive` scripts what the child does once the runner is listening. */
function fakeSpawn(drive: (child: FakeChild) => void): { spawnFn: SpawnFn; spawned: Spawned[] } {
  const spawned: Spawned[] = [];
  const spawnFn: SpawnFn = (command, args, options) => {
    const child = new FakeChild();
    spawned.push({ command, args, cwd: options.cwd, child });
    setImmediate(() => drive(child));
    return child;
  };
  return { spawnFn, spawned };
}

const streamText = (lines: readonly string[]): string => lines.map((l) => `${l}\n`).join("");

function resultLine(subtype: string): string {
  return JSON.stringify({
    type: "result",
    subtype,
    is_error: subtype !== "success",
    total_cost_usd: 0.02,
    num_turns: 1,
    modelUsage: { "claude-haiku-5-5": {} },
  });
}

describe("createClaudeRunner", () => {
  it("runs claude, parses the stream across split chunks and writes evidence", async () => {
    const { spawnFn, spawned } = fakeSpawn((child) => {
      child.write(`noise before json\r\n${streamText(SMOKE_STRUCTURED_STREAM)}`);
      child.stderr.emit("data", Buffer.from("a warning\n"));
      child.emit("close", 0);
    });
    const seen: string[] = [];
    const result = await createClaudeRunner(spawnFn)(request(), { onLine: (l) => seen.push(l) });

    expect(spawned).toHaveLength(1);
    expect(spawned[0]?.command).toBe("claude");
    expect(spawned[0]?.args).toEqual(BASE_ARGV);
    expect(spawned[0]?.cwd).toBe("/repo");
    expect(spawned[0]?.child.stdinEnded).toBe(true);
    expect(seen).toEqual(["noise before json", ...SMOKE_STRUCTURED_STREAM]);

    expect(result).toMatchObject({
      outcome: "success",
      subtype: "success",
      purpose: "hooks-check",
      modelRequested: "haiku",
      models: ["claude-haiku-5-5"],
      claudeVersion: "2.1.312",
      structuredOutput: { word: "ok" },
      stderr: "a warning\n",
    });
    expect(result.streamPath).toBe(join(workDir, "agent-runs", `${result.runId}.jsonl`));
    expect(await readFile(result.streamPath ?? "", "utf8")).toBe(
      streamText(["noise before json", ...SMOKE_STRUCTURED_STREAM]),
    );
    const ledger = await readFile(join(workDir, "telemetry", "ledger.jsonl"), "utf8");
    expect(JSON.parse(ledger.trim())).toMatchObject({
      event: "RunSummary",
      run_id: result.runId,
      outcome: "success",
      models: ["claude-haiku-5-5"],
    });
    expect(result.ledgerPath).toBe(join(workDir, "telemetry", "ledger.jsonl"));
  });

  it("flushes a final line that has no trailing newline", async () => {
    const { spawnFn } = fakeSpawn((child) => {
      child.write(resultLine("success"));
      child.emit("close", 0);
    });
    const result = await createClaudeRunner(spawnFn)(request());
    expect(result.outcome).toBe("success");
    expect(result.costUsd).toBe(0.02);
  });

  it.each([
    ["error_max_budget_usd", "budget-exceeded"],
    ["error_during_execution", "error"],
    ["error_max_turns", "error"],
  ])("maps result subtype %s to outcome %s", async (subtype, outcome) => {
    const { spawnFn } = fakeSpawn((child) => {
      child.write(`${resultLine(subtype)}\n`);
      child.emit("close", 1);
    });
    const result = await createClaudeRunner(spawnFn)(request());
    expect(result.outcome).toBe(outcome);
    expect(result.subtype).toBe(subtype);
    expect(result.streamPath).not.toBeNull();
  });

  it("reports error when the process exits without a result line", async () => {
    const { spawnFn } = fakeSpawn((child) => {
      child.stderr.emit("data", "Error: not logged in\n");
      child.emit("close", 1);
    });
    const result = await createClaudeRunner(spawnFn)(request());
    expect(result).toMatchObject({
      outcome: "error",
      subtype: null,
      stderr: "Error: not logged in\n",
    });
    expect(result.ledgerPath).not.toBeNull();
  });
});

describe("createClaudeRunner interruptions and refusals", () => {
  it("kills the child and reports timeout when the wall clock passes", async () => {
    const { spawnFn, spawned } = fakeSpawn(() => undefined);
    const result = await createClaudeRunner(spawnFn)(request({ timeoutMs: 20 }));
    expect(result.outcome).toBe("timeout");
    expect(spawned[0]?.child.signals).toEqual(["SIGTERM"]);
    expect(result.streamPath).not.toBeNull();
  });

  it("kills the child and reports cancelled when the signal aborts", async () => {
    const controller = new AbortController();
    const { spawnFn, spawned } = fakeSpawn((child) => {
      child.write(`${SMOKE_STRUCTURED_STREAM[0]}\n`);
      controller.abort();
    });
    const result = await createClaudeRunner(spawnFn)(request(), { signal: controller.signal });
    expect(result.outcome).toBe("cancelled");
    expect(spawned[0]?.child.signals).toEqual(["SIGTERM"]);
    expect(result.hooks).toHaveLength(1);
  });

  it("does not spawn when the signal is already aborted", async () => {
    const { spawnFn, spawned } = fakeSpawn(() => undefined);
    const controller = new AbortController();
    controller.abort();
    const result = await createClaudeRunner(spawnFn)(request(), { signal: controller.signal });
    expect(result.outcome).toBe("cancelled");
    expect(spawned).toHaveLength(0);
  });

  it("reports spawn-failed on a spawn error event and writes no evidence", async () => {
    const { spawnFn } = fakeSpawn((child) => {
      child.emit("error", new Error("spawn claude ENOENT"));
      child.emit("close", null);
    });
    const result = await createClaudeRunner(spawnFn)(request());
    expect(result.outcome).toBe("spawn-failed");
    expect(result.stderr).toContain("spawn claude ENOENT");
    expect(result.streamPath).toBeNull();
  });

  it("reports spawn-failed when spawn throws", async () => {
    const spawnFn: SpawnFn = () => {
      throw new Error("bad cwd");
    };
    const result = await createClaudeRunner(spawnFn)(request());
    expect(result).toMatchObject({
      outcome: "spawn-failed",
      stderr: "could not run claude: bad cwd",
    });
  });

  it("refuses invalid hook settings without spawning", async () => {
    const { spawnFn, spawned } = fakeSpawn(() => undefined);
    const settings = { hooks: { PostToolUse: [{ hooks: [{ type: "command" }] }] } };
    const result = await createClaudeRunner(spawnFn)(request({ settings }));
    expect(spawned).toHaveLength(0);
    expect(result.outcome).toBe("invalid-settings");
    expect(result.stderr).toContain("hooks.PostToolUse");
    expect(result.streamPath).toBeNull();
  });

  it.each([
    [{ prompt: "  " }, "prompt is empty"],
    [{ prompt: "--dangerously" }, 'starts with "-"'],
    [{ maxBudgetUsd: 0 }, "must be a positive number"],
    [{ maxBudgetUsd: Number.NaN }, "must be a positive number"],
  ])("throws for a bad request %o", async (overrides, message) => {
    const { spawnFn, spawned } = fakeSpawn(() => undefined);
    await expect(createClaudeRunner(spawnFn)(request(overrides))).rejects.toThrow(message);
    expect(spawned).toHaveLength(0);
  });
});

function evalRequest(overrides: Partial<PluginEvalRequest> = {}): PluginEvalRequest {
  return {
    taskType: "harness-check",
    pluginDir: "/studio/.work/skills-eval/plugin",
    resultPath: "/studio/.work/skills-eval/result.json",
    cwd: "/studio/.work/skills-eval",
    runs: 2,
    maxCostUsd: 0.5,
    model: "haiku",
    timeoutMs: 600_000,
    ...overrides,
  };
}

const EVAL_ARGV = [
  "plugin",
  "eval",
  "/studio/.work/skills-eval/plugin",
  "--json",
  "/studio/.work/skills-eval/result.json",
  "--trust-plugin",
  "--no-publish",
  "--runs",
  "2",
  "--max-cost-usd",
  "0.5",
  "--ablation",
  "none",
  "--model",
  "haiku",
];

describe("createPluginEval", () => {
  type ExecCall = { command: string; args: string[]; options: ExecOptions };
  const exec = (out: Partial<ExecOutput>) => {
    const calls: ExecCall[] = [];
    const pluginEval = createPluginEval(async (command, args, options) => {
      calls.push({ command, args: [...args], options });
      return { ...EXEC_OK, ...out };
    });
    return { pluginEval, calls };
  };

  it("builds the documented argv with ablation none and the cost ceiling", () => {
    expect(buildPluginEvalArgv(evalRequest())).toEqual(EVAL_ARGV);
    const argv = buildPluginEvalArgv(evalRequest({ runs: 1, maxCostUsd: 2, model: "sonnet" }));
    expect(argv[argv.indexOf("--runs") + 1]).toBe("1");
    expect(argv[argv.indexOf("--max-cost-usd") + 1]).toBe("2");
    expect(argv[argv.indexOf("--model") + 1]).toBe("sonnet");
  });

  it("runs claude plugin eval in the request's cwd under its timeout and reports the exit", async () => {
    const { pluginEval, calls } = exec({ exitCode: 2, stderr: "cost ceiling reached\n" });
    expect(await pluginEval(evalRequest())).toEqual({
      argv: EVAL_ARGV,
      exitCode: 2,
      stderr: "cost ceiling reached\n",
      timedOut: false,
    });
    expect(calls).toEqual([
      {
        command: "claude",
        args: EVAL_ARGV,
        options: { cwd: "/studio/.work/skills-eval", timeoutMs: 600_000 },
      },
    ]);
  });

  it("reports a timeout and a missing binary as the process boundary saw them", async () => {
    const timeout = exec({ exitCode: null, timedOut: true });
    expect(await timeout.pluginEval(evalRequest())).toMatchObject({
      exitCode: null,
      timedOut: true,
    });
    const missing = exec({ exitCode: null, errorCode: "ENOENT", stderr: "spawn claude ENOENT" });
    expect(await missing.pluginEval(evalRequest())).toMatchObject({
      exitCode: null,
      stderr: "spawn claude ENOENT",
      timedOut: false,
    });
  });

  it.each([
    [{ runs: 0 }, "runs must be a positive integer"],
    [{ runs: 1.5 }, "runs must be a positive integer"],
    [{ maxCostUsd: 0 }, "maxCostUsd must be a positive number"],
    [{ maxCostUsd: Number.NaN }, "maxCostUsd must be a positive number"],
    [{ timeoutMs: 0 }, "timeoutMs must be a positive number"],
    [{ timeoutMs: Number.POSITIVE_INFINITY }, "timeoutMs must be a positive number"],
  ])("throws for a bad eval request %o without running", async (overrides, message) => {
    const { pluginEval, calls } = exec({});
    await expect(pluginEval(evalRequest(overrides))).rejects.toThrow(message);
    expect(calls).toHaveLength(0);
  });
});
