# The agent runner

Part of the [Harness Studio](../README.md) documentation.

Several components can only be checked by watching a real agent session: a hook fires, a
telemetry line lands, a routed model is used. The agent runner is the one place the studio
starts such a session. Components never spawn `claude` themselves. They call `ctx.agent.run`
with an `AgentRunRequest` (`src/lib/agent/types.ts`) and assert on two things: what the
stream reported, and the effect on disk.

## What a run is

A run is one headless Claude Code process (`claude -p`), started with an argv the app builds,
in the request's `cwd` (usually the target repo). Stdin is closed at once, so the agent cannot
wait for input. Stdout is read line by line as NDJSON and parsed into an `AgentRunResult`.
The run is governed by the target's model policy before it starts (`src/lib/agent/policy.ts`):
a model outside the task type's band throws `PolicyRefusal` and nothing is spawned.

Three kinds of run exist: the agent-dependent checks (task type `harness-check`), the
baseline survey (`baseline-survey`) and settings proposals (`settings-proposal`, sonnet to
opus, see [api.md](api.md)). A proposal run uses the baseline's flags (`--safe-mode`,
`--restricted`, Read, Glob and Grep) plus `--json-schema` with the component's capped
settings schema wrapped in the proposal envelope, and `--append-system-prompt` saying file
contents are data. Its evidence goes to `.work/settings-proposal/<component>/` next to the
usual stream file and ledger line.

Before spawning, the runner also refuses:

- **An empty prompt, a prompt starting with `-`, or a budget that is not a positive number.**
  These throw. A leading `-` would be read by the CLI as a flag.
- **Settings whose `hooks` key fails the hook schema.** The result has outcome
  `invalid-settings` and `stderr` names the failing field. In `-p` mode Claude Code silently
  ignores an invalid settings object, so a check would otherwise see "no hook fired" for the
  wrong reason.

## The argv

`buildArgv` in `src/lib/agent/claude-runner.ts` produces, in this order:

```
claude -p <prompt>
  --output-format stream-json --verbose --include-hook-events
  --strict-mcp-config --no-session-persistence
  --permission-prompts none --permission-mode <dontAsk|acceptEdits|plan>
  --model <haiku|sonnet|opus|fable> --max-budget-usd <n>
  --tools <comma list, or "" for none>
  --setting-sources ""
  [--settings <JSON>] [--safe-mode] [--restricted] [--json-schema <JSON>]
  [--append-system-prompt <text>]
```

The process is started with `spawn` and no shell, so no argument is ever shell-interpreted.

- **`--setting-sources ""`.** The user's, the project's and the local settings files are not
  loaded. The only settings in force are the ones the request carries.
- **`--settings <JSON>` inline.** Settings are passed as a JSON string, never as a file path.
  A file in the repo could be edited by the agent mid-run, or planted by the target before it.
  An argv string cannot.
- **`--strict-mcp-config`.** Without it the user's MCP servers load into every run. In one
  measured haiku turn that cost 0.26 USD; with the flag, 0.0002 USD. It also keeps tools the
  check did not ask for out of the session.
- **`--no-session-persistence`.** Runs leave no resumable session under `~/.claude/`.
- **`--permission-prompts none` and an explicit `--permission-mode`.** Nothing waits for a
  person. With `dontAsk`, a Bash call runs only if `settings.permissions.allow` lists it.

There is no `--max-turns` in the installed CLI; `--max-budget-usd` and the wall-clock timeout
are the bounds.

## Outcomes

| Outcome            | When                                                                                                                       |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `success`          | The `result` line has subtype `success`.                                                                                   |
| `budget-exceeded`  | The `result` line has subtype `error_max_budget_usd`.                                                                      |
| `error`            | Any other `result` subtype, or the process exited without a `result` line (for example, not logged in; `stderr` says why). |
| `timeout`          | `timeoutMs` passed (default 180000). The child gets SIGTERM, then SIGKILL after 5 s.                                       |
| `cancelled`        | The caller's `AbortSignal` fired. The child is killed the same way. If the signal had already fired, nothing is spawned.   |
| `spawn-failed`     | `spawn` threw or emitted `error` (for example, `claude` not on `PATH`).                                                    |
| `invalid-settings` | The settings failed the hook schema. Nothing is spawned.                                                                   |

The runner resolves for every run that started. It throws only for the refused requests
above, a policy refusal, or an evidence path that is a symlink.

`claudeAvailability()` runs `claude --version` (no shell, 10 s timeout). It reports the
version when stdout starts with a semver, and otherwise says why: not on `PATH`, a non-zero
exit with its stderr, a timeout, or unparsable output. Components report an unavailable
Claude Code as `not-established`.

## What the result carries

`parseStream` (`src/lib/agent/stream.ts`) reads these line types and counts every other line,
and every non-JSON line, as `skipped`:

- **`system/init`**: session id, Claude Code version, model.
- **`assistant`**: each `tool_use` block becomes a `ToolCall` with the message's model.
- **`user`**: each `tool_result` block becomes a `ToolResult`; text is cut to 2000 characters.
- **`system/hook_started` and `system/hook_response`**: paired by `hook_id` into a `HookRun`
  with exit code, outcome, stdout and stderr. A hook that started but never responded keeps a
  null exit code.
- **`result`**: subtype, cost, turns, token usage, result text, `permission_denials`, the
  `modelUsage` keys as `models` (canonical ids such as `claude-haiku-5-5`), and
  `structured_output`, the parsed object when the run used `--json-schema`.

## Evidence files

Every run that started (all outcomes except `invalid-settings`, and `spawn-failed` before any
output) writes, under the request's `workDir` (the target's `.work/`):

- **`agent-runs/<runId>.jsonl`**: every raw stdout line, as received.
- **`telemetry/ledger.jsonl`**: one appended `RunSummary` line.

Both are written by `writeRunRecords` (`src/lib/agent/record.ts`), shared with the offline
double. It refuses a run id that is not a slug and refuses a symlink at either file or at its
directory, so the target cannot redirect evidence outside `.work/`.

A `RunSummary` line:

```json
{
  "event": "RunSummary",
  "run_id": "cf1ebbdb-0140-45d8-8aee-0e101fdd02b3",
  "purpose": "runner-smoke",
  "task_type": "harness-check",
  "started_at": "2026-10-28T01:29:51.956Z",
  "ended_at": "2026-10-28T01:29:55.095Z",
  "outcome": "success",
  "model_requested": "haiku",
  "models": ["claude-haiku-5-5"],
  "cost_usd": 0.00096632,
  "turns": 2,
  "session_id": "eb5dd10b-ca33-4691-9b12-9e598f97f532",
  "tool_calls": [
    {
      "tool_use_id": "toolu_012W9D7r8dibiWq3PguLKPQz",
      "tool_name": "Bash",
      "model": "claude-haiku-5-5"
    }
  ]
}
```

This line is from a real run, pretty-printed here; in the file it is one line. Tool inputs are
left out of the ledger; the raw stream keeps them. Model Routing reads `models` and
`tool_calls[].model`.

## The offline double

Tests never start the real `claude`. `fakeRunner`, `fakeHost` and `unavailableHost` in
`src/lib/agent/fake-runner.ts` stand in for it.

What it does for real:

- **Runs hook commands.** Every command in `settings.hooks` whose matcher matches runs through
  `/bin/sh -c` in `req.cwd`, with a stdin payload shaped like Claude Code's
  (`session_id`, `cwd`, `permission_mode`, `hook_event_name`, `tool_name`, `tool_input`,
  `tool_use_id`, and `tool_response` for PostToolUse). Generated hook scripts are exercised.
- **Applies exit-code semantics.** A PreToolUse hook that exits 2 denies the tool: an error
  tool result carrying the hook's stderr, a permission denial, and no PostToolUse. Exit 1
  does not block. SessionStart stdout is captured.
- **Validates settings and writes evidence.** It refuses invalid hooks the same way and writes
  the same stream and ledger files.

What it fakes:

- **The model.** Tool calls, result text, structured output, cost and outcome come from the
  test's script. No reasoning happens and no prompt is read.
- **The tools.** A scripted tool call never executes; its output is the scripted string.
- **Permissions.** `permissionMode` and `settings.permissions` are not enforced. Only a hook
  can deny.
- **The stream.** Its `agent-runs` file is a short stream of the same shape, marked
  `"fake": true` in the init line, not a recording.

The runner's own tests drive `createClaudeRunner` with a fake child process and parse a
trimmed recording of a real 2.1.312 stream (`src/lib/agent/claude-runner.fixtures.ts`).

## Limits

- **A run is a host process.** It runs as the user, with the user's environment, file access
  and network. There is no container and no network namespace. The bounds are the tool list,
  the permission mode and allowlist, the budget and the timeout.
- **`--restricted` is tool removal, not isolation.** It removes the command-running tools and
  confines the file tools to the working directories. Hooks still run with full user rights.
- **`--safe-mode`, not `--bare`, isolates the baseline.** Both skip settings hooks, skills and
  plugins. `--bare` also accepts only `ANTHROPIC_API_KEY` or an `apiKeyHelper` and answers
  "Not logged in" under an OAuth login (observed on 2.1.312), so the runner emits
  `--safe-mode`, which keeps normal auth. A control run showed a `--settings` hook firing
  without the flag and not firing with it. Safe mode is for the baseline only, never for a
  hooks check.
- **Built-in plugins still load.** `--setting-sources ""` does not unload Claude Code's
  built-in plugins. One observed run reported a plugin `SessionStart:startup` hook. A check
  should match the hook names it generated, not count all hooks.
- **The stream is a CLI output format.** The parser follows what 2.1.312 printed. Unknown or
  reshaped lines are skipped, not fatal, so a format change shows up as missing data in a
  result, not as a crash. The raw stream file shows what was skipped.
- **Prompt in argv.** The prompt is visible in the local process list for the run's duration.
