# Telemetry

Part of the [Harness Studio](../../README.md) documentation.

An agent's own account of its work is the weakest record of it. Telemetry is what the harness
captures at the point where an event occurs: the tool, its input, a short excerpt of the
result, the time, and for each run the model and cost. This component generates the hooks that
write an append-only ledger, a script the agent calls to record a decision, and a schema file
that holds the six retention answers. The live check runs an agent under those hooks and
compares the ledger with what the stream reported. Telemetry depends on Hooks in
the component graph.

Telemetry records activity. It does not show that an agent's conclusion is correct or that an
observed behavior matters for security.

## Config

Stored in the app-owned target config under `components["telemetry"]`. Plan refuses with a 400
and an example when the entry is absent. Unknown keys are rejected.

| Field            | Required | Default                                                                               | Meaning                                                                                                                                                       |
| ---------------- | -------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `retention`      | yes      |                                                                                       | The six retention answers: `keep`, `detail`, `validFor`, `audience`, `entersContext`, `revised`. All are required text.                                       |
| `events`         | no       | `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Stop`, `SessionEnd` | Hook events written to the ledger; any event the hook schema knows.                                                                                           |
| `redactPatterns` | no       | none                                                                                  | JavaScript regular expressions, case-sensitive and without flags. A match is replaced with `[redacted]`. A pattern that matches the empty string is rejected. |

```json
{
  "components": {
    "telemetry": {
      "retention": {
        "keep": "every tool invocation, its outcome and duration, plus each run's model and cost",
        "detail": "tool name and input, a bounded response excerpt, model, tokens and cost per run",
        "validFor": "the life of the target revision; a new revision starts a new reading",
        "audience": "the researcher improving the harness, never the agent during research",
        "entersContext": "never automatically; only when a human asks a question the ledger answers",
        "revised": "never; the ledger is append-only and is rotated, not edited"
      },
      "events": [
        "SessionStart",
        "UserPromptSubmit",
        "PreToolUse",
        "PostToolUse",
        "Stop",
        "SessionEnd"
      ],
      "redactPatterns": ["AKIA[0-9A-Z]{16}", "ghp_[A-Za-z0-9]{36}"]
    }
  }
}
```

### Proposing settings with Claude

The proposal prompt has Claude Code read `.env.example`, the auth or API client modules, the
README configuration section and the secrets the CI workflows use first, then propose this
block. The answer is capped: each retention answer at most 120 characters, at most 8 events, at
most 4 redact patterns of 60.

## Generated files

| Path                             | Content                                                                        |
| -------------------------------- | ------------------------------------------------------------------------------ |
| `<agentInstructionFile>`         | A marker block `<!-- harness-studio:telemetry -->` (see below).                |
| `scripts/hooks/ledger-append.sh` | The ledger writer every hook runs.                                             |
| `scripts/decision.sh`            | Records a Decision line: `bash scripts/decision.sh "<what>" "<why>"`.          |
| `.work/telemetry/schema.md`      | The ledger line schema, the six retention answers, the redaction rules.        |
| `<hooksFile>`                    | One hook per configured event, merged in; other keys and hooks are left alone. |

The marker block says what is recorded and where; that the harness records it, not the agent's
account of its work, so the agent must never write to the ledger; that the ledger almost never
enters the context window, and a bounded slice such as `tail -n 20` is the most to read; the
decision-line convention; and the redaction rule, ending with "treat the ledger as sensitive
regardless".

### Hooks file

Each event gets an entry running `bash scripts/hooks/ledger-append.sh`. Tool events
(`PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `PermissionRequest`) use an empty matcher,
which means every tool. Hook identity is `(event, matcher, command)`: a hook already present
is not added twice, and when every wanted hook is present the file is not rewritten, so its
formatting survives. A file that is not JSON, or whose `hooks` key is malformed, is named in
the refusal and left unchanged.

### The ledger writer

Claude Code runs the hook with the repo as its working directory and the hook payload on stdin.
The writer appends one JSON line to `.work/telemetry/ledger.jsonl` under the studio folder that holds the
script. An optional first argument names another ledger file, which the live check uses for its
probe. The writer always exits 0 and prints nothing to stdout, because a `SessionStart` hook's
stdout is added to the agent's context. Every problem is one `telemetry:` line on stderr and no
ledger line: stdin that is not a JSON object, `node` missing from `PATH`, a redaction pattern
that cannot compile, or a path that is a symlink.

A line holds `ts`, `event`, `session_id`, `cwd`, `tool_name`, `tool_use_id`, `tool_input`
(only `command`, `file_path` and `url`, each cut to 500 characters), `tool_response_excerpt`
(the first 300 characters of stdout, else of content), `duration_ms` and, for
`UserPromptSubmit`, `prompt_excerpt` (200 characters). Absent fields are left out. The full
schema, with Decision and RunSummary lines, is in `.work/telemetry/schema.md`. Reasoning
summaries are recorded only when a stream provides one and are marked absent otherwise; they
are never invented.

The line is written with one `write` to a file opened with `O_APPEND` and `O_NOFOLLOW`, mode
`0600`. `.work`, `.work/telemetry` and the ledger itself are refused when they are symlinks,
so a symlink committed to the repo cannot send the write outside it. All JSON and pattern work
runs in `node -e` with constant code: the patterns reach it as a JSON array in an environment
variable, the paths as argv and the payload on stdin, never spliced into code.

### Redaction

Before a line is written, each string is redacted, then cut, so a secret that straddles a cut
is masked whole. Matches become `[redacted]`:

- the value of every environment variable named in the comma list `HARNESS_REDACT_ENV`, when
  the value is four characters or longer, so a short value does not shred the line
- the value of `Authorization:` and `Cookie:` headers, also `Proxy-Authorization` and
  `Set-Cookie`, up to the end of the line or a quote
- the token after `Bearer`
- the value after `password=` or `password:`, also `passwd`, quoted or not
- each configured `redactPatterns` entry

Redaction is pattern-based. A secret in another shape is not caught, so treat the ledger as
sensitive regardless.

`scripts/decision.sh` hands its two arguments to the same writer, so a Decision line gets the
same redaction, with each field cut to 500 characters. It exits 2 with a usage line when it does
not get exactly two non-empty arguments.

## Live check

Evaluate first compares both scripts and the hooks file with what plan generates now. Then it
runs the redaction probe, which needs no agent. Then it runs the agent.

1. **Probe.** A crafted `PostToolUse` payload holding `Authorization: Bearer abc123` and
   `password=hunter2` is piped through `bash scripts/hooks/ledger-append.sh`, run from the
   studio folder, into the studio folder's `.work/telemetry/redaction-probe.jsonl`. The line
   must contain `[redacted]` and neither secret.
2. **Agent run.** The run starts in the studio folder with the repo added, and uses task type
   `harness-check`, the policy's floor model, a budget of 0.25 USD, only the Bash tool and
   `Bash(echo:*)` allowed. Its inline settings hold exactly the generated hook entries. The
   prompt asks for `echo telemetry-one`, then `echo telemetry-two`, then a one-word reply. The
   check counts the ledger lines before and after.

| State             | Condition                                                                                                                                                                                                                                                                                                                                         |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `established`     | Every `tool_use` id from the stream has a `PostToolUse` ledger line; the `PreToolUse` and `PostToolUse` counts for those ids are equal (compared only when `PreToolUse` is a configured event); a `RunSummary` line with this run's id and the stream's models exists; the stream shows a `PostToolUse` hook event for every call, all exiting 0. |
| `blocked`         | The writer could not run or wrote no probe line (its exit code and stderr are kept), or the agent ran but the ledger is incomplete. The gap and `check.json` name each missing `tool_use` id.                                                                                                                                                     |
| `failed`          | A generated script or the hooks file differs from plan (nothing is run), or the probe line still holds a sample secret or has no mask.                                                                                                                                                                                                            |
| `not-established` | Not built (a malformed marker block or hooks file counts as missing and is named), no config entry, Claude Code unavailable, `PostToolUse` not among the configured events, the run did not start or did not succeed (for example over budget), the agent made no tool call, or evidence could not be written.                                    |

On a completed comparison, the `interpreted` list answers "what did the agent run, with which
model, and why?" from the new ledger lines alone: each command from `tool_input.command`, the
model from the `RunSummary` line, each Decision line or "no decision line recorded", and the
reasoning-summary status. Evaluate writes, under `.work/telemetry/`:

| Path                    | Content                                                                                                                                                                                 |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `redaction-probe.jsonl` | The probe's single ledger line, reset on every evaluation.                                                                                                                              |
| `check.new-lines.jsonl` | The ledger lines written during the run, verbatim.                                                                                                                                      |
| `check.json`            | Line counts before and after, the `tool_use` ids, the missing ids, Pre and Post counts, the event counts, the `RunSummary` line, the redaction sample, the stream path and the verdict. |

The raw stream is at `.work/agent-runs/<run id>.jsonl`; its path is in `observed` and in
`check.json`.

## Limits

- One run of two `echo` commands under inline settings the studio passes. It shows these hooks
  record those events. It does not show that the repo's own settings file loads them in a
  normal session, or that every tool and event is covered.
- Coverage is checked for Bash only. A tool whose payload differs may leave fewer fields.
- The probe proves the sample secrets are masked. It does not prove that a secret in another
  shape, or one matching only a configured pattern, is masked.
- Lines are matched by `tool_use` id and run id, but the new lines are those after the earlier
  line count. Another process writing the ledger during the run adds lines to the comparison.
- The `RunSummary` line carries no token counts. They are in the raw stream's `usage`.
- Ledger rotation, and who reads it, are outside the component: the retention answers record
  the intent, nothing enforces them.
