/**
 * The agent boundary: one typed request to run the user's local Claude Code headlessly, and
 * the typed account of what the stream reported. Components never spawn `claude` themselves;
 * they call `ctx.agent.run` with a request and assert on the result plus the on-disk effect.
 */

/** Model aliases in cost order, cheapest first. The order defines a routing band. */
export const MODEL_ALIASES = ["haiku", "sonnet", "opus", "fable"] as const;

export type ModelAlias = (typeof MODEL_ALIASES)[number];

/** Permission modes a spawned run may use. `bypassPermissions` is never offered. */
export const PERMISSION_MODES = ["dontAsk", "acceptEdits", "plan"] as const;

export type PermissionMode = (typeof PERMISSION_MODES)[number];

/** A settings object passed inline with `--settings`, so the run cannot modify it. */
export type SettingsJson = Record<string, unknown>;

export interface AgentRunRequest {
  /** Slug naming why the run happens, for example `memory-check`; used in evidence paths. */
  purpose: string;
  /** The model-policy task type the run is governed under, for example `harness-check`. */
  taskType: string;
  /** Working directory for the run; usually the target repo, sometimes a sandbox under it. */
  cwd: string;
  /** Absolute path of the studio folder's `.work` directory, where the stream and ledger land. */
  workDir: string;
  /** `--add-dir`: extra directories the file tools may reach, for example the target repo. */
  addDirs?: readonly string[];
  prompt: string;
  model: ModelAlias;
  maxBudgetUsd: number;
  /** Built-in tools made available; an empty list disables every tool. */
  tools: readonly string[];
  permissionMode: PermissionMode;
  /** App-owned settings (hooks, permissions) loaded with `--settings`; validated first. */
  settings?: SettingsJson;
  /**
   * `--safe-mode`: every customization off (CLAUDE.md, skills, plugins, hooks, MCP) with normal
   * auth. Used for the baseline only. `--bare` is not used: it refuses an OAuth login.
   */
  safeMode?: boolean;
  /** `--restricted`: no command or network tools; file tools confined to `cwd` and `addDirs`. */
  restricted?: boolean;
  /** `--json-schema`: the result must be an object matching this schema. */
  jsonSchema?: Record<string, unknown>;
  appendSystemPrompt?: string;
  /** Hard wall-clock limit; the child is killed when it passes. */
  timeoutMs?: number;
}

export interface ToolCall {
  toolUseId: string;
  name: string;
  input: unknown;
  /** Canonical model that issued the call, from the assistant message. */
  model: string;
}

export interface ToolResult {
  toolUseId: string;
  isError: boolean;
  /** Text content, cut to a bounded length by the runner. */
  content: string;
}

export interface HookRun {
  hookId: string;
  /** For example `PostToolUse:Bash`. */
  hookName: string;
  event: string;
  exitCode: number | null;
  outcome: string | null;
  stdout: string;
  stderr: string;
}

export interface PermissionDenial {
  toolName: string;
  toolInput: unknown;
}

export interface TokenUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
}

export const RUN_OUTCOMES = [
  "success",
  "error",
  "budget-exceeded",
  "timeout",
  "cancelled",
  "spawn-failed",
  "invalid-settings",
] as const;

export type RunOutcome = (typeof RUN_OUTCOMES)[number];

export interface AgentRunResult {
  runId: string;
  purpose: string;
  taskType: string;
  startedAt: string;
  endedAt: string;
  outcome: RunOutcome;
  /** The raw `result` subtype from the stream, for example `error_max_budget_usd`. */
  subtype: string | null;
  sessionId: string | null;
  claudeVersion: string | null;
  /** The model alias requested. */
  modelRequested: ModelAlias;
  /** Canonical model ids the stream reported, for example `claude-haiku-5-5`. */
  models: string[];
  costUsd: number | null;
  turns: number | null;
  usage: TokenUsage | null;
  toolCalls: ToolCall[];
  toolResults: ToolResult[];
  hooks: HookRun[];
  permissionDenials: PermissionDenial[];
  resultText: string | null;
  /** The parsed structured output when `jsonSchema` was given, else null. */
  structuredOutput: unknown;
  /** Absolute path of the raw NDJSON stream under `.work/agent-runs/`, or null if unwritten. */
  streamPath: string | null;
  /** Absolute path of the ledger the run summary was appended to, or null if unwritten. */
  ledgerPath: string | null;
  stderr: string;
}

export interface AgentRunOptions {
  signal?: AbortSignal;
  /** Called with each raw stream line as it arrives; for job progress. */
  onLine?: (line: string) => void;
}

/** Runs one headless agent session; never throws for a run that started and ended. */
export type AgentRunner = (req: AgentRunRequest, opts?: AgentRunOptions) => Promise<AgentRunResult>;

/**
 * One `claude plugin eval` over a plugin directory the app scaffolded. The tool runs each
 * eval case itself and writes its `--json` document to `resultPath`; the caller reads that.
 */
export interface PluginEvalRequest {
  /** The model-policy task type the eval is governed under, for example `harness-check`. */
  taskType: string;
  /** Absolute path of the plugin directory holding the skill, the prompts and the graders. */
  pluginDir: string;
  /** Absolute path the tool writes its result document to. */
  resultPath: string;
  /** Working directory for the eval. */
  cwd: string;
  /** Agent runs per case. */
  runs: number;
  /** Hard spend ceiling for the whole eval. */
  maxCostUsd: number;
  model: ModelAlias;
  /** Hard wall-clock limit; the child is killed when it passes. */
  timeoutMs: number;
}

export interface PluginEvalResult {
  /** The arguments `claude` ran with, without the program name. */
  argv: string[];
  /** Exit code, or null when the process did not exit normally. */
  exitCode: number | null;
  stderr: string;
  /** True when the timeout killed the process. */
  timedOut: boolean;
}

/** Runs one `claude plugin eval`; resolves for every outcome of a process that was started. */
export type PluginEvalRunner = (req: PluginEvalRequest) => Promise<PluginEvalResult>;

export interface ClaudeAvailability {
  available: boolean;
  /** `claude --version` output, for example `2.1.312`, when available. */
  version: string | null;
  /** Why it is unavailable, for the `not-established` reason. */
  reason: string | null;
}

/** Relative to `.work/`: the append-only ledger every run summary and telemetry hook writes. */
export const LEDGER_FILE = "telemetry/ledger.jsonl";

/** Relative to `.work/`: directory holding one raw stream per run. */
export const AGENT_RUNS_DIR = "agent-runs";

/** The ledger line the runner appends after every run; Model Routing reads `models`. */
export interface RunSummaryLine {
  event: "RunSummary";
  run_id: string;
  purpose: string;
  task_type: string;
  started_at: string;
  ended_at: string;
  outcome: RunOutcome;
  model_requested: ModelAlias;
  models: string[];
  cost_usd: number | null;
  turns: number | null;
  session_id: string | null;
  tool_calls: { tool_use_id: string; tool_name: string; model: string }[];
}
