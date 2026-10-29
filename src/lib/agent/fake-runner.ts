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

import { createAgentHost, DEFAULT_POLICY, type AgentHost } from "@/lib/agent/policy";
import { writeRunRecords } from "@/lib/agent/record";
import type {
  AgentRunRequest,
  AgentRunResult,
  AgentRunner,
  HookRun,
  PermissionDenial,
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
    if (pre.some((o) => o.denied)) {
      const reason = pre.find((o) => o.denied)?.run.stderr ?? "denied by hook";
      sim.toolResults.push({ toolUseId, isError: true, content: reason });
      sim.denials.push({ toolName: call.name, toolInput: call.input });
      continue;
    }
    const output = call.output ?? "ok";
    sim.toolResults.push({ toolUseId, isError: false, content: output });
    const post = await fireHooks(
      hooks,
      "PostToolUse",
      {
        ...payload,
        hook_event_name: "PostToolUse",
        tool_response: { stdout: output, stderr: "", interrupted: false },
        duration_ms: 12,
      },
      req.cwd,
    );
    sim.hooks.push(...post.map((o) => o.run));
  }
  return sim;
}

async function sessionHooks(
  req: AgentRunRequest,
  sessionId: string,
  hooks: HooksMap | undefined,
  prompt: string,
): Promise<{ start: HookRun[]; end: HookRun[] }> {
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
  const end = [
    ...(await fireHooks(
      hooks,
      "Stop",
      { ...base, hook_event_name: "Stop", stop_hook_active: false },
      req.cwd,
    )),
    ...(await fireHooks(
      hooks,
      "SessionEnd",
      { ...base, hook_event_name: "SessionEnd", reason: "prompt_input_exit" },
      req.cwd,
    )),
  ];
  return { start: start.map((o) => o.run), end: end.map((o) => o.run) };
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
    const session = await sessionHooks(req, sessionId, hooks, req.prompt);
    const sim = await simulateTools(req, chosen, sessionId, hooks);
    const result = buildResult(req, chosen, startedAt, {
      sessionId,
      sim,
      hooks: [...session.start, ...sim.hooks, ...session.end],
    });
    const paths = await writeRunRecords(req.workDir, result, rawLines(result));
    return { ...result, ...paths };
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
  );
}

/** An agent host over a scripted runner that reports Claude Code as available. */
export function fakeHost(script: ScriptFor, calls: AgentRunRequest[] = []): AgentHost {
  return createAgentHost(
    fakeRunner(script, calls),
    async () => ({ available: true, version: "fake", reason: null }),
    DEFAULT_POLICY,
  );
}
