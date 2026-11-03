/**
 * The offline test double for the agent boundary. It emits the same kind of result the real
 * runner does, writes the same evidence files, and really executes the hook commands found in
 * the request's settings with a stdin payload shaped like Claude Code's, so Hooks, Telemetry
 * and Security Boundaries checks can run without Claude Code and without the network.
 *
 * Only the container, network and agent boundary is faked: hook scripts run for real.
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { createAgentHost, DEFAULT_POLICY, type AgentHost } from "@/lib/agent/policy";
import { writeRunRecords } from "@/lib/agent/record";
import type {
  AgentRunRequest,
  AgentRunResult,
  AgentRunner,
  HookRun,
  PermissionDenial,
  PluginEvalRunner,
  ToolCall,
  ToolResult,
} from "@/lib/agent/types";
import { hooksProblem, type HookEntry, type HooksMap } from "@/lib/generation/hooks-file";

/** Canonical model id the fake reports for each alias. */
export const FAKE_MODEL_IDS = {
  haiku: "claude-haiku-5-5",
  sonnet: "claude-sonnet-5-5",
  opus: "claude-opus-5-5",
  fable: "claude-fable-5-1",
} as const;

export interface ScriptedToolCall {
  name: string;
  input: Record<string, unknown>;
  /** What the tool returns when the hooks allow it; `"ok"` when omitted. */
  output?: string;
}

/** What one fake run does. */
export interface FakeScript {
  /** Tool calls the agent makes, in order; each runs the matching Pre/PostToolUse hooks. */
  toolCalls?: ScriptedToolCall[];
  resultText?: string;
  structuredOutput?: unknown;
  costUsd?: number;
  /** Override the run outcome, for example `budget-exceeded`. */
  outcome?: AgentRunResult["outcome"];
  /** Skip executing hook commands; default runs them. */
  skipHooks?: boolean;
  /**
   * Tool calls the agent makes when a Stop hook blocks its first stop, given what the agent
   * sees: the block reason. The Stop hooks then fire again with `stop_hook_active` true.
   */
  afterStopBlock?: (block: { sessionId: string; reason: string }) => ScriptedToolCall[];
}

export type ScriptFor = FakeScript | ((req: AgentRunRequest) => FakeScript);

const HOOK_TIMEOUT_MS = 10_000;
const MAX_HOOK_OUTPUT = 4000;

interface HookOutcome {
  run: HookRun;
  denied: boolean;
}

function matches(entry: HookEntry, toolName: string): boolean {
  if (entry.matcher === undefined || entry.matcher === "") return true;
  try {
    return new RegExp(`^(?:${entry.matcher})$`).test(toolName);
  } catch {
    return entry.matcher === toolName;
  }
}

/**
 * Runs one hook command the way Claude Code does: in the session's working directory, with
 * `CLAUDE_PROJECT_DIR` set to it, so a hook written as `"$CLAUDE_PROJECT_DIR"/scripts/...`
 * resolves inside the studio folder the run was started from.
 */
function execHook(
  command: string,
  stdin: string,
  cwd: string,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = execFile(
      "/bin/sh",
      ["-c", command],
      {
        cwd,
        env: { ...process.env, CLAUDE_PROJECT_DIR: cwd },
        timeout: HOOK_TIMEOUT_MS,
        encoding: "utf8",
        maxBuffer: 1024 * 1024,
      },
      (error, stdout, stderr) => {
        const code =
          error === null ? 0 : typeof error.code === "number" ? error.code : (error.code ?? 1);
        resolve({
          code: typeof code === "number" ? code : 1,
          stdout: stdout.slice(0, MAX_HOOK_OUTPUT),
          stderr: stderr.slice(0, MAX_HOOK_OUTPUT),
        });
      },
    );
    child.stdin?.end(stdin);
  });
}

async function fireHooks(
  hooks: HooksMap | undefined,
  event: keyof HooksMap,
  payload: Record<string, unknown>,
  cwd: string,
): Promise<HookOutcome[]> {
  const outcomes: HookOutcome[] = [];
  const toolName = typeof payload["tool_name"] === "string" ? payload["tool_name"] : "";
  const entries = (hooks?.[event] ?? []).filter((entry) => matches(entry, toolName));
  const commands = entries.flatMap((entry) => entry.hooks.map((hook) => hook.command));
  for (const command of commands) {
    const { code, stdout, stderr } = await execHook(command, JSON.stringify(payload), cwd);
    outcomes.push({
      run: {
        hookId: randomUUID(),
        hookName: toolName === "" ? event : `${event}:${toolName}`,
        event,
        exitCode: code,
        outcome: outcomeOf(code),
        stdout,
        stderr,
      },
      denied: event === "PreToolUse" && code === 2,
    });
  }
  return outcomes;
}

function outcomeOf(code: number): string {
  if (code === 0) return "success";
  return code === 2 ? "blocking" : "non-blocking-error";
}

function basePayload(req: AgentRunRequest, sessionId: string): Record<string, unknown> {
  return {
    session_id: sessionId,
    transcript_path: `${req.workDir}/agent-runs/${sessionId}.transcript.jsonl`,
    cwd: req.cwd,
    permission_mode: req.permissionMode,
  };
}

/** Directories a run's file tools may reach: `cwd` plus `addDirs`, like Claude Code. */
function reachable(req: AgentRunRequest, path: string): boolean {
  const roots = [req.cwd, ...(req.addDirs ?? [])].map((root) => resolve(root));
  const target = resolve(path);
  return roots.some((root) => target === root || target.startsWith(`${root}/`));
}

/**
 * Performs a `Write` tool call for real, as Claude Code would: the file is created with its
 * parents inside the run's reachable directories. Returns null for any other call.
 */
function performWrite(
  req: AgentRunRequest,
  call: ScriptedToolCall,
): Omit<ToolResult, "toolUseId"> | null {
  if (call.name !== "Write") return null;
  const path = call.input["file_path"];
  const content = call.input["content"];
  if (typeof path !== "string" || typeof content !== "string") {
    return { isError: true, content: "Write needs file_path and content" };
  }
  if (!reachable(req, path)) {
    return { isError: true, content: `${path} is outside the run's directories` };
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return { isError: false, content: `File created successfully at: ${path}` };
}

interface Simulation {
  toolCalls: ToolCall[];
  toolResults: ToolResult[];
  hooks: HookRun[];
  denials: PermissionDenial[];
}

async function simulateTools(
  req: AgentRunRequest,
  script: FakeScript,
  sessionId: string,
  hooks: HooksMap | undefined,
): Promise<Simulation> {
  const sim: Simulation = { toolCalls: [], toolResults: [], hooks: [], denials: [] };
  const model = FAKE_MODEL_IDS[req.model];
  for (const call of script.toolCalls ?? []) {
    const toolUseId = `toolu_${randomUUID().replaceAll("-", "").slice(0, 24)}`;
    sim.toolCalls.push({ toolUseId, name: call.name, input: call.input, model });
    const payload = {
      ...basePayload(req, sessionId),
      hook_event_name: "PreToolUse",
      tool_name: call.name,
      tool_input: call.input,
      tool_use_id: toolUseId,
    };
    const pre = await fireHooks(hooks, "PreToolUse", payload, req.cwd);
    sim.hooks.push(...pre.map((o) => o.run));
    const denied = pre.find((o) => o.denied);
    if (denied !== undefined) {
      const reason = denied.run.stderr === "" ? "denied by hook" : denied.run.stderr;
      sim.toolResults.push({ toolUseId, isError: true, content: reason });
      sim.denials.push({ toolName: call.name, toolInput: call.input });
      continue;
    }
    await completeCall(req, call, { toolUseId, payload, hooks }, sim);
  }
  return sim;
}

interface CallContext {
  toolUseId: string;
  payload: Record<string, unknown>;
  hooks: HooksMap | undefined;
}

/** The allowed call runs (a Write for real, anything else as scripted) and PostToolUse fires. */
async function completeCall(
  req: AgentRunRequest,
  call: ScriptedToolCall,
  ctx: CallContext,
  sim: Simulation,
): Promise<void> {
  const written = performWrite(req, call);
  if (written?.isError === true) {
    sim.toolResults.push({ toolUseId: ctx.toolUseId, ...written });
    return;
  }
  const output = written?.content ?? call.output ?? "ok";
  sim.toolResults.push({ toolUseId: ctx.toolUseId, isError: false, content: output });
  const post = await fireHooks(
    ctx.hooks,
    "PostToolUse",
    {
      ...ctx.payload,
      hook_event_name: "PostToolUse",
      tool_response: { stdout: output, stderr: "", interrupted: false },
      duration_ms: 12,
    },
    req.cwd,
  );
  sim.hooks.push(...post.map((o) => o.run));
}

async function startHooks(
  req: AgentRunRequest,
  sessionId: string,
  hooks: HooksMap | undefined,
  prompt: string,
): Promise<HookRun[]> {
  const base = basePayload(req, sessionId);
  const start = [
    ...(await fireHooks(
      hooks,
      "SessionStart",
      { ...base, hook_event_name: "SessionStart", source: "startup" },
      req.cwd,
    )),
    ...(await fireHooks(
      hooks,
      "UserPromptSubmit",
      { ...base, hook_event_name: "UserPromptSubmit", prompt },
      req.cwd,
    )),
  ];
  return start.map((o) => o.run);
}

function fireStop(
  req: AgentRunRequest,
  sessionId: string,
  hooks: HooksMap | undefined,
  active: boolean,
): Promise<HookOutcome[]> {
  const payload = {
    ...basePayload(req, sessionId),
    hook_event_name: "Stop",
    stop_hook_active: active,
  };
  return fireHooks(hooks, "Stop", payload, req.cwd);
}

/**
 * The end of the turn the way Claude Code runs it: Stop hooks fire; if one exits 2 the agent
 * continues with the block reason, runs the script's `afterStopBlock` calls, and the Stop
 * hooks fire again with `stop_hook_active` true; then SessionEnd fires.
 */
async function endHooks(
  req: AgentRunRequest,
  script: FakeScript,
  sessionId: string,
  hooks: HooksMap | undefined,
): Promise<{ hooks: HookRun[]; sim: Simulation }> {
  const first = await fireStop(req, sessionId, hooks, false);
  const runs = first.map((o) => o.run);
  let sim: Simulation = { toolCalls: [], toolResults: [], hooks: [], denials: [] };
  const blocked = first.find((o) => o.run.exitCode === 2);
  if (blocked !== undefined) {
    const calls = script.afterStopBlock?.({ sessionId, reason: blocked.run.stderr }) ?? [];
    sim = await simulateTools(req, { toolCalls: calls }, sessionId, hooks);
    runs.push(...(await fireStop(req, sessionId, hooks, true)).map((o) => o.run));
  }
  const end = await fireHooks(
    hooks,
    "SessionEnd",
    { ...basePayload(req, sessionId), hook_event_name: "SessionEnd", reason: "prompt_input_exit" },
    req.cwd,
  );
  return { hooks: [...runs, ...end.map((o) => o.run)], sim };
}

function invalidSettings(req: AgentRunRequest, problem: string, startedAt: string): AgentRunResult {
  return {
    runId: randomUUID(),
    purpose: req.purpose,
    taskType: req.taskType,
    startedAt,
    endedAt: new Date().toISOString(),
    outcome: "invalid-settings",
    subtype: null,
    sessionId: null,
    claudeVersion: "fake",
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
    stderr: `settings refused before the run: ${problem}`,
  };
}

/** A stream shaped like Claude Code's, so the evidence file reads the same way. */
function rawLines(result: AgentRunResult): string[] {
  const model = result.models[0] ?? "fake";
  return [
    JSON.stringify({
      type: "system",
      subtype: "init",
      model,
      session_id: result.sessionId,
      fake: true,
    }),
    ...result.toolCalls.map((call) =>
      JSON.stringify({
        type: "assistant",
        message: {
          model,
          content: [{ type: "tool_use", id: call.toolUseId, name: call.name, input: call.input }],
        },
      }),
    ),
    JSON.stringify({
      type: "result",
      subtype: result.subtype,
      total_cost_usd: result.costUsd,
      num_turns: result.turns,
      result: result.resultText,
    }),
  ];
}

function mergeSimulations(first: Simulation, second: Simulation): Simulation {
  return {
    toolCalls: [...first.toolCalls, ...second.toolCalls],
    toolResults: [...first.toolResults, ...second.toolResults],
    hooks: [...first.hooks, ...second.hooks],
    denials: [...first.denials, ...second.denials],
  };
}

interface Pieces {
  sessionId: string;
  sim: Simulation;
  hooks: HookRun[];
}

function buildResult(
  req: AgentRunRequest,
  chosen: FakeScript,
  startedAt: string,
  pieces: Pieces,
): AgentRunResult {
  const { sessionId, sim, hooks } = pieces;
  const outcome = chosen.outcome ?? "success";
  return {
    runId: randomUUID(),
    purpose: req.purpose,
    taskType: req.taskType,
    startedAt,
    endedAt: new Date().toISOString(),
    outcome,
    subtype: outcome,
    sessionId,
    claudeVersion: "fake",
    modelRequested: req.model,
    models: [FAKE_MODEL_IDS[req.model]],
    costUsd: chosen.costUsd ?? 0.001,
    turns: sim.toolCalls.length + 1,
    usage: { input: 10, output: 5, cacheRead: 0, cacheCreation: 0 },
    toolCalls: sim.toolCalls,
    toolResults: sim.toolResults,
    hooks,
    permissionDenials: sim.denials,
    resultText: chosen.resultText ?? "done",
    structuredOutput: chosen.structuredOutput ?? null,
    streamPath: null,
    ledgerPath: null,
    stderr: "",
  };
}

/**
 * Builds a scripted runner.
 *
 * Args:
 *   script: The script for every run, or a function choosing one per request.
 *   calls: Receives every request, for assertions.
 *
 * Returns:
 *   A runner that executes the request's settings hooks for real (unless `skipHooks`),
 *   writes the stream and ledger evidence under `req.workDir`, and resolves with the result.
 */
export function fakeRunner(script: ScriptFor, calls: AgentRunRequest[] = []): AgentRunner {
  return async (req) => {
    calls.push(req);
    const startedAt = new Date().toISOString();
    const chosen = typeof script === "function" ? script(req) : script;
    const settings = req.settings ?? {};
    const problem = hooksProblem(settings);
    if (problem !== null) return invalidSettings(req, problem, startedAt);
    const hooks =
      chosen.skipHooks === true ? undefined : (settings["hooks"] as HooksMap | undefined);
    const sessionId = randomUUID();
    const start = await startHooks(req, sessionId, hooks, req.prompt);
    const sim = await simulateTools(req, chosen, sessionId, hooks);
    const end = await endHooks(req, chosen, sessionId, hooks);
    const result = buildResult(req, chosen, startedAt, {
      sessionId,
      sim: mergeSimulations(sim, end.sim),
      hooks: [...start, ...sim.hooks, ...end.hooks],
    });
    const paths = await writeRunRecords(req.workDir, result, rawLines(result));
    return { ...result, ...paths };
  };
}

/** A plugin-eval runner for tests that never expect one; reaching it is the failure. */
export function noPluginEval(
  reason = "plugin eval attempted without a scripted eval",
): PluginEvalRunner {
  return async () => {
    throw new Error(reason);
  };
}

/** An agent host for tests where Claude Code is absent: every check must report that. */
export function unavailableHost(reason = "claude is not installed in this test"): AgentHost {
  return createAgentHost(
    async () => {
      throw new Error("agent run attempted while Claude Code is unavailable");
    },
    async () => ({ available: false, version: null, reason }),
    DEFAULT_POLICY,
    noPluginEval("plugin eval attempted while Claude Code is unavailable"),
  );
}

/**
 * An agent host over a scripted runner that reports Claude Code as available. The plugin
 * eval refuses unless the test scripts one.
 */
export function fakeHost(
  script: ScriptFor,
  calls: AgentRunRequest[] = [],
  pluginEval: PluginEvalRunner = noPluginEval(),
): AgentHost {
  return createAgentHost(
    fakeRunner(script, calls),
    async () => ({ available: true, version: "fake", reason: null }),
    DEFAULT_POLICY,
    pluginEval,
  );
}
