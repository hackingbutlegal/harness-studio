/**
 * The production agent runner: spawns the user's installed Claude Code headlessly with a
 * fixed, app-owned argv, parses its `stream-json` output, and writes the run's evidence. The
 * process boundary is injected (`createClaudeRunner`, `createClaudeAvailability`) so tests
 * never start the real `claude`.
 */
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { StringDecoder } from "node:string_decoder";

import { writeRunRecords } from "@/lib/agent/record";
import { parseStream, type ParsedStream, type StreamResult } from "@/lib/agent/stream";
import type {
  AgentRunOptions,
  AgentRunRequest,
  AgentRunResult,
  AgentRunner,
  ClaudeAvailability,
  PluginEvalRequest,
  PluginEvalRunner,
  RunOutcome,
} from "@/lib/agent/types";
import { hooksProblem } from "@/lib/generation/hooks-file";

const CLAUDE_BIN = "claude";
const VERSION_TIMEOUT_MS = 10_000;
/** Wall-clock limit when the request names none. */
export const DEFAULT_TIMEOUT_MS = 180_000;
/** After SIGTERM, how long the child gets before SIGKILL. */
const KILL_GRACE_MS = 5000;
const MAX_STDERR_CHARS = 20_000;
const MAX_EXEC_OUTPUT_BYTES = 16 * 1024 * 1024;
const SEMVER_PREFIX = /^(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/;

/** What `claude --version` (or any command run to completion) produced. */
export interface ExecOutput {
  /** Exit code, or null when the process did not exit normally. */
  exitCode: number | null;
  stdout: string;
  stderr: string;
  /** Node's error code when the process could not start, for example `ENOENT`. */
  errorCode: string | null;
  /** True when the timeout killed the process. */
  timedOut: boolean;
}

export interface ExecOptions {
  /** Hard wall-clock limit; the child is killed when it passes. */
  timeoutMs: number;
  /** Working directory; the app's own when omitted. */
  cwd?: string;
}

/** Runs a command without a shell to completion; resolves for every outcome, never rejects. */
export type ExecFn = (
  command: string,
  args: readonly string[],
  options: ExecOptions,
) => Promise<ExecOutput>;

const execNoShell: ExecFn = (command, args, options) =>
  new Promise((resolve) => {
    execFile(
      command,
      [...args],
      {
        cwd: options.cwd,
        timeout: options.timeoutMs,
        killSignal: "SIGKILL",
        maxBuffer: MAX_EXEC_OUTPUT_BYTES,
        encoding: "utf8",
      },
      (error, stdout, stderr) => {
        if (error === null) {
          resolve({ exitCode: 0, stdout, stderr, errorCode: null, timedOut: false });
          return;
        }
        resolve({
          exitCode: typeof error.code === "number" ? error.code : null,
          stdout,
          stderr: stderr === "" ? error.message : stderr,
          errorCode: typeof error.code === "string" ? error.code : null,
          timedOut: error.killed === true && error.code === null,
        });
      },
    );
  });

function unavailable(reason: string): ClaudeAvailability {
  return { available: false, version: null, reason };
}

function availabilityFrom(out: ExecOutput): ClaudeAvailability {
  if (out.errorCode === "ENOENT") {
    return unavailable("claude is not on PATH; install Claude Code or add it to PATH");
  }
  if (out.timedOut) {
    return unavailable(`claude --version did not answer within ${VERSION_TIMEOUT_MS / 1000}s`);
  }
  if (out.exitCode !== 0) {
    const how = out.exitCode === null ? "without an exit code" : `with code ${out.exitCode}`;
    return unavailable(`claude --version exited ${how}: ${out.stderr.trim().slice(0, 500)}`);
  }
  const match = SEMVER_PREFIX.exec(out.stdout.trim());
  if (match?.[1] === undefined) {
    return unavailable(
      `claude --version printed no version: ${JSON.stringify(out.stdout.trim().slice(0, 200))}`,
    );
  }
  return { available: true, version: match[1], reason: null };
}

/** Builds an availability check over an injected process boundary. */
export function createClaudeAvailability(exec: ExecFn): () => Promise<ClaudeAvailability> {
  return async () =>
    availabilityFrom(await exec(CLAUDE_BIN, ["--version"], { timeoutMs: VERSION_TIMEOUT_MS }));
}

/** Reports whether `claude` is on `PATH` and which version answers. */
export const claudeAvailability = createClaudeAvailability(execNoShell);

/**
 * Builds the argv for one headless run. Settings go inline as JSON, never as a path, so the
 * agent cannot edit the settings it runs under; `--setting-sources ""` and
 * `--strict-mcp-config` keep the user's and the repo's own settings and MCP servers out.
 *
 * Args:
 *   req: The run request.
 *
 * Returns:
 *   Arguments for `claude`, without the program name.
 */
export function buildArgv(req: AgentRunRequest): string[] {
  const argv = [
    "-p",
    req.prompt,
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-hook-events",
    "--strict-mcp-config",
    "--no-session-persistence",
    "--permission-prompts",
    "none",
    "--permission-mode",
    req.permissionMode,
    "--model",
    req.model,
    "--max-budget-usd",
    String(req.maxBudgetUsd),
    "--tools",
    req.tools.join(","),
    "--setting-sources",
    "",
  ];
  if (req.settings !== undefined) argv.push("--settings", JSON.stringify(req.settings));
  if (req.addDirs !== undefined && req.addDirs.length > 0) argv.push("--add-dir", ...req.addDirs);
  if (req.safeMode === true) argv.push("--safe-mode");
  if (req.restricted === true) argv.push("--restricted");
  if (req.jsonSchema !== undefined) argv.push("--json-schema", JSON.stringify(req.jsonSchema));
  if (req.appendSystemPrompt !== undefined) {
    argv.push("--append-system-prompt", req.appendSystemPrompt);
  }
  return argv;
}

/** The slice of a child process the runner uses; `node:child_process` children satisfy it. */
export interface ChildLike {
  stdout: { on(event: "data", listener: (chunk: Buffer | string) => void): unknown };
  stderr: { on(event: "data", listener: (chunk: Buffer | string) => void): unknown };
  stdin: { end(): unknown };
  on(event: "error", listener: (error: Error) => void): unknown;
  on(event: "close", listener: (code: number | null) => void): unknown;
  kill(signal?: NodeJS.Signals): boolean;
}

export type SpawnFn = (
  command: string,
  args: readonly string[],
  options: { cwd: string },
) => ChildLike;

const spawnNoShell: SpawnFn = (command, args, options) =>
  spawn(command, [...args], { cwd: options.cwd, stdio: "pipe", shell: false });

function refuseBadRequest(req: AgentRunRequest): void {
  if (req.prompt.trim() === "") {
    throw new Error(`agent run ${req.purpose}: the prompt is empty; give the run one task`);
  }
  if (req.prompt.startsWith("-")) {
    throw new Error(
      `agent run ${req.purpose}: the prompt starts with "-" and would be read as a flag; ` +
        "reword it to start with a letter",
    );
  }
  if (!Number.isFinite(req.maxBudgetUsd) || req.maxBudgetUsd <= 0) {
    throw new Error(
      `agent run ${req.purpose}: maxBudgetUsd must be a positive number, got ${req.maxBudgetUsd}`,
    );
  }
}

type EndReason = "exited" | "timeout" | "cancelled" | "spawn-failed";

interface ChildEnd {
  reason: EndReason;
  lines: string[];
  stderr: string;
}

/** Splits a byte stream into lines, holding a partial line until its newline arrives. */
function lineSplitter(emit: (line: string) => void): {
  push: (chunk: Buffer | string) => void;
  flush: () => void;
} {
  const decoder = new StringDecoder("utf8");
  let pending = "";
  const emitLine = (raw: string): void => {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line.trim() !== "") emit(line);
  };
  return {
    push(chunk) {
      pending += typeof chunk === "string" ? chunk : decoder.write(chunk);
      const parts = pending.split("\n");
      pending = parts.pop() ?? "";
      for (const part of parts) emitLine(part);
    },
    flush() {
      emitLine(pending + decoder.end());
      pending = "";
    },
  };
}

function terminate(child: ChildLike): void {
  child.kill("SIGTERM");
  setTimeout(() => child.kill("SIGKILL"), KILL_GRACE_MS).unref();
}

function startChild(spawnFn: SpawnFn, req: AgentRunRequest): ChildLike | Error {
  try {
    return spawnFn(CLAUDE_BIN, buildArgv(req), { cwd: req.cwd });
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

function superviseChild(
  child: ChildLike,
  req: AgentRunRequest,
  opts: AgentRunOptions,
): Promise<ChildEnd> {
  return new Promise((resolve) => {
    const end: ChildEnd = { reason: "exited", lines: [], stderr: "" };
    const splitter = lineSplitter((line) => {
      end.lines.push(line);
      opts.onLine?.(line);
    });
    const stop = (reason: EndReason): void => {
      if (end.reason !== "exited") return;
      end.reason = reason;
      terminate(child);
    };
    const timer = setTimeout(() => stop("timeout"), req.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    const onAbort = (): void => stop("cancelled");
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      resolve(end);
    };
    child.stdout.on("data", splitter.push);
    child.stderr.on("data", (chunk) => {
      end.stderr = (end.stderr + String(chunk)).slice(0, MAX_STDERR_CHARS);
    });
    child.on("error", (error) => {
      end.reason = "spawn-failed";
      end.stderr = `${end.stderr}could not run claude: ${error.message}`;
      finish();
    });
    child.on("close", () => {
      splitter.flush();
      finish();
    });
    child.stdin.end();
  });
}

function outcomeOf(reason: EndReason, parsed: ParsedStream): RunOutcome {
  if (reason !== "exited") return reason;
  const subtype = parsed.result?.subtype;
  if (subtype === "success") return "success";
  return subtype === "error_max_budget_usd" ? "budget-exceeded" : "error";
}

interface RunFrame {
  req: AgentRunRequest;
  runId: string;
  startedAt: string;
}

function emptyResult(frame: RunFrame, outcome: RunOutcome, stderr: string): AgentRunResult {
  const { req, runId, startedAt } = frame;
  return {
    runId,
    purpose: req.purpose,
    taskType: req.taskType,
    startedAt,
    endedAt: new Date().toISOString(),
    outcome,
    subtype: null,
    sessionId: null,
    claudeVersion: null,
    modelRequested: req.model,
    models: [],
    costUsd: null,
    turns: null,
    usage: null,
    toolCalls: [],
    toolResults: [],
    hooks: [],
    permissionDenials: [],
    resultText: null,
    structuredOutput: null,
    streamPath: null,
    ledgerPath: null,
    stderr,
  };
}

type ResultLineFields = Pick<
  AgentRunResult,
  | "subtype"
  | "costUsd"
  | "turns"
  | "usage"
  | "permissionDenials"
  | "resultText"
  | "structuredOutput"
>;

function resultLineFields(result: StreamResult | null): ResultLineFields {
  if (result === null) {
    return {
      subtype: null,
      costUsd: null,
      turns: null,
      usage: null,
      permissionDenials: [],
      resultText: null,
      structuredOutput: null,
    };
  }
  return {
    subtype: result.subtype,
    costUsd: result.costUsd,
    turns: result.turns,
    usage: result.usage,
    permissionDenials: result.permissionDenials,
    resultText: result.text,
    structuredOutput: result.structuredOutput,
  };
}

function resultFrom(frame: RunFrame, end: ChildEnd): AgentRunResult {
  const parsed = parseStream(end.lines);
  return {
    ...emptyResult(frame, outcomeOf(end.reason, parsed), end.stderr),
    ...resultLineFields(parsed.result),
    sessionId: parsed.sessionId,
    claudeVersion: parsed.claudeVersion,
    models: parsed.models,
    toolCalls: parsed.toolCalls,
    toolResults: parsed.toolResults,
    hooks: parsed.hooks,
  };
}

async function runOnce(
  spawnFn: SpawnFn,
  frame: RunFrame,
  opts: AgentRunOptions,
): Promise<AgentRunResult> {
  const problem = hooksProblem(frame.req.settings ?? {});
  if (problem !== null) {
    return emptyResult(frame, "invalid-settings", `settings refused before the run: ${problem}`);
  }
  if (opts.signal?.aborted === true) {
    return emptyResult(frame, "cancelled", "the run was cancelled before it started");
  }
  const child = startChild(spawnFn, frame.req);
  if (child instanceof Error) {
    return emptyResult(frame, "spawn-failed", `could not run claude: ${child.message}`);
  }
  const end = await superviseChild(child, frame.req, opts);
  const result = resultFrom(frame, end);
  if (end.reason === "spawn-failed" && end.lines.length === 0) return result;
  const paths = await writeRunRecords(frame.req.workDir, result, end.lines);
  return { ...result, ...paths };
}

/**
 * Builds the production runner over an injected spawn function.
 *
 * The runner refuses invalid hook settings without spawning (`invalid-settings`), runs
 * `claude` with `buildArgv(req)` in `req.cwd` with stdin closed, kills it on timeout or abort,
 * and for every run that started writes the raw stream and a ledger line under `req.workDir`.
 *
 * Args:
 *   spawnFn: Starts the child process; `node:child_process.spawn` without a shell by default.
 *
 * Returns:
 *   An `AgentRunner`. It throws for an empty prompt, a prompt starting with "-", a
 *   non-positive budget, or an evidence path that is a symlink.
 */
export function createClaudeRunner(spawnFn: SpawnFn): AgentRunner {
  return async (req, opts = {}) => {
    refuseBadRequest(req);
    const frame = { req, runId: randomUUID(), startedAt: new Date().toISOString() };
    return runOnce(spawnFn, frame, opts);
  };
}

/** Runs one headless Claude Code session. */
export const claudeRunner: AgentRunner = createClaudeRunner(spawnNoShell);

/**
 * Builds the argv for one `claude plugin eval`. `--ablation none` keeps the Skill grader in
 * the score: under `with-without`, graders marked with-only, including `tool_used: Skill`,
 * become a plugin-fired indicator instead of part of the score.
 *
 * Args:
 *   req: The eval request.
 *
 * Returns:
 *   Arguments for `claude`, without the program name.
 */
export function buildPluginEvalArgv(req: PluginEvalRequest): string[] {
  return [
    "plugin",
    "eval",
    req.pluginDir,
    "--json",
    req.resultPath,
    "--trust-plugin",
    "--no-publish",
    "--runs",
    String(req.runs),
    "--max-cost-usd",
    String(req.maxCostUsd),
    "--ablation",
    "none",
    "--model",
    req.model,
  ];
}

function refuseBadEval(req: PluginEvalRequest): void {
  if (!Number.isInteger(req.runs) || req.runs < 1) {
    throw new Error(`plugin eval: runs must be a positive integer, got ${req.runs}`);
  }
  if (!Number.isFinite(req.maxCostUsd) || req.maxCostUsd <= 0) {
    throw new Error(`plugin eval: maxCostUsd must be a positive number, got ${req.maxCostUsd}`);
  }
  if (!Number.isFinite(req.timeoutMs) || req.timeoutMs <= 0) {
    throw new Error(`plugin eval: timeoutMs must be a positive number, got ${req.timeoutMs}`);
  }
}

/**
 * Builds the plugin-eval runner over an injected process boundary.
 *
 * The runner throws for a non-positive `runs`, `maxCostUsd` or `timeoutMs` without spawning,
 * else runs `claude` with `buildPluginEvalArgv(req)` in `req.cwd` and kills it on timeout.
 *
 * Args:
 *   exec: Runs the command to completion; `node:child_process.execFile` without a shell by
 *     default.
 */
export function createPluginEval(exec: ExecFn): PluginEvalRunner {
  return async (req) => {
    refuseBadEval(req);
    const argv = buildPluginEvalArgv(req);
    const out = await exec(CLAUDE_BIN, argv, { cwd: req.cwd, timeoutMs: req.timeoutMs });
    return { argv, exitCode: out.exitCode, stderr: out.stderr, timedOut: out.timedOut };
  };
}

/** Runs one `claude plugin eval` with the user's installed Claude Code. */
export const claudePluginEval: PluginEvalRunner = createPluginEval(execNoShell);
