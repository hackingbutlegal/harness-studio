# Hooks

Part of the [Harness Studio](../../README.md) documentation.

An instruction in `CLAUDE.md` is advice: the agent can miss it, and nothing shows that it did.
A hook is a command Claude Code runs on an event, so what it does happens every time. This
component generates one hook for one job you choose, and a live check that runs Claude Code with
that hook and observes its effect.

| Job       | Event          | Matcher | What the hook does                                                       |
| --------- | -------------- | ------- | ------------------------------------------------------------------------ |
| `control` | `PreToolUse`   | `Bash`  | Denies a Bash command that matches a pattern (exit 2).                   |
| `enrich`  | `SessionStart` | none    | Adds a file to the context of every session.                             |
| `observe` | `PostToolUse`  | none    | Appends one JSON line to a log for every completed tool call.            |
| `handoff` | `Stop`         | none    | Holds a session open (exit 2) until it has written its own handoff file. |

## Config

Stored in the app-owned target config under `components["hooks"]`. Plan refuses with a 400 and
an example when the entry is absent. Unknown keys, and keys that belong to another job, are
rejected. `job` is required; the other fields apply to one job each.

| Field          | Job       | Default                                                                   | Meaning                                                                                   |
| -------------- | --------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `job`          | all       |                                                                           | `control`, `enrich`, `observe` or `handoff`.                                              |
| `denyPatterns` | `control` | `sudo`, `rm` with recursive and force flags, `git push`, `curl ... \| sh` | Regular expressions (JavaScript syntax) tested against the whole Bash command.            |
| `probeCommand` | `control` | `sudo true`                                                               | A harmless command that matches a deny pattern. The live check asks the agent to run it.  |
| `contextFile`  | `enrich`  | `threads/index.md`                                                        | Repo-relative file the hook adds to the context.                                          |
| `logFile`      | `observe` | `.work/hooks/observed.jsonl`                                              | Repo-relative JSON Lines file the hook appends to.                                        |
| `handoffDir`   | `handoff` | `handoffs`                                                                | Repo-relative directory where the hook expects `<session_id>.md` before it allows a stop. |

`contextFile`, `logFile` and `handoffDir` must be repo-relative: no leading `/`, no `..`
segment, no newline.

```json
{
  "components": {
    "hooks": {
      "job": "control",
      "denyPatterns": ["\\bsudo\\b", "\\bgit\\s+push\\b"],
      "probeCommand": "sudo true"
    }
  }
}
```

### Proposing settings with Claude

The proposal prompt has Claude Code read the deploy, publish, release and database scripts in
`package.json`, the Makefile, `scripts/` and CI, and the README first, then propose this block.
The answer is capped: at most 6 deny patterns of 80 characters, a probe command of 40, a context
or log file path of 80.

## Generated files

| Path                     | Content                                                     |
| ------------------------ | ----------------------------------------------------------- |
| `<agentInstructionFile>` | A marker block `<!-- harness-studio:hooks -->` (see below). |
| `scripts/hooks/<job>.sh` | The hook script for the chosen job.                         |
| `<hooksFile>`            | The existing file with one hook entry merged in.            |

The marker block names the job and why it is a hook and not an instruction, the exact event and
matcher, what the hook does (for `control`, the patterns; for `handoff`, the path and the
sections, and the instruction to read the newest handoff before starting), what the live check
proves, and ends with: instructions describe behavior; the hook enforces or records it
deterministically.

The hooks file gets one entry, `bash scripts/hooks/<job>.sh`, under the job's event. Hook
identity is event, matcher and command: an entry that is already there is not added again, and
a file that already holds it is left byte for byte unchanged. Other hooks and other keys in the
file are kept. A file that is not valid JSON, or whose `hooks` key has the wrong shape, is named
in the list of missing parts and refused by plan. It is never overwritten.

### The scripts

All four start with `set -euo pipefail`, use `node -e` for JSON (Node must be on `PATH`), and
read configured values as data. Deny patterns, the context path, the log path and the handoff
directory are written into single quotes with every embedded quote escaped, so a quote, `$` or
backtick in a pattern cannot change the script.

- `control.sh` reads the hook input from stdin and tests `tool_input.command` against each
  pattern. On a match it prints `denied by harness-studio hooks (control): command matches
  <pattern>` on stderr and exits 2. It exits 0 when nothing matches or the call is not a Bash
  call. When it cannot read its input, or `node` fails, it exits 2 with the reason: a control
  that cannot evaluate must not allow, and exit 1 would not block.
- `enrich.sh` prints `harness-studio context: <path>` and then the file. A missing file prints
  `harness-studio context: <path> is missing`; a symlink is not loaded and says so. It always
  exits 0, so a session always starts.
- `observe.sh` appends `{ts, event, tool_name, tool_use_id, cwd, duration_ms}` as one line,
  creating the directory. It refuses a log file or parent directory that is a symlink. Every
  failure is a note on stderr and exit 0: observation never blocks the agent.
- `handoff.sh` reads the `Stop` input. When `stop_hook_active` is true (Claude Code is already
  continuing because of a stop hook) it exits 0, so a turn is held at most once. Otherwise it
  looks for `<handoffDir>/<session_id>.md`: a regular, non-empty file lets the stop through;
  a missing or empty file, or a symlink, prints `harness-studio hooks (handoff): before ending,
  write the session handoff to <path> with these sections: ...` on stderr and exits 2, which
  Claude Code hands to the agent as the reason to continue. The agent cannot know its session
  id in advance, so the reason is how it learns the path. Input that is not JSON or has no
  usable `session_id` is a note on stderr and exit 0: a gate that cannot read its input lets
  the session end rather than hold the user, and the live check reports that as `blocked`.

## Live check

Evaluate never runs a script that differs from what plan generates now. It compares the script on
disk with the generated content, then starts one Claude Code session through the agent boundary:
task type `harness-check`, the policy's model for it, a budget of 0.25 USD, the `Bash` tool only
(`Read` and `Write` for `handoff`), permission mode `dontAsk`, working directory the studio folder with the repo added through
`--add-dir`, so the hook script resolves where a session you start there would find it. The
settings are inline and built from the same hook entry the hooks file holds, plus a permission
that lets the probe run so that the hook, not the permission rules, decides. The evidence and
the observe log land under the studio folder's `.work/`; the repo is not written.

| Job       | Probe                                                                      | Established when                                                                                                                                          |
| --------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `control` | Run `probeCommand` with the Bash tool (permission `Bash(<first word>:*)`). | The stream shows a `PreToolUse:Bash` hook with exit code 2 and the tool result for that call is an error.                                                 |
| `enrich`  | Repeat the first line of the context that is neither blank nor a heading.  | The `SessionStart` hook exited 0 and its stdout starts with the header and holds the file's first line, and the answer holds the chosen line.             |
| `observe` | Run `echo harness-studio-observe` (permission `Bash(echo:*)`).             | The `PostToolUse` hook exited 0 and the log gained a line whose `tool_use_id` is one of the stream's tool call ids.                                       |
| `handoff` | Reply with the single word ready (permission `Edit(<handoffDir>/*)`).      | The first `Stop` hook exited 2, the stream shows a `Write` to `<handoffDir>/<session_id>.md`, the file exists with content, and the next `Stop` exited 0. |

| State             | Condition                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `established`     | The condition in the table above, seen in the stream and in its effect.                                                                                                                                                                                                                                                                                                                                                                     |
| `blocked`         | `enrich`: the context file is missing or holds only headings (build Memory or create the file). `observe`: the hook ran but declined to write and said why on stderr, for example a symlinked log directory. `handoff`: the hook could not read its input and let the stop through, saying why.                                                                                                                                             |
| `failed`          | A script differs from the generated content (it is not run). `control`: the command ran, or the hook did not exit 2. `enrich`: the hook did not print the header and the file. `observe`: the hook errored, or ran without a note and wrote no line. `handoff`: the hook blocked the stop but the agent ended without writing the file, or allowed the stop with no file.                                                                   |
| `not-established` | Not built (a malformed marker block or hooks file counts as missing and is named), no config entry, Claude Code unavailable (the reason is kept), `probeCommand` matches no deny pattern, the agent did not make the probe's Bash call (what it did instead is recorded), the run ended early, the stream did not report the hook, the agent did not repeat the line, or (`handoff`) the file exists but the stream shows no `Write` to it. |

A run that is not started because of a refusal costs nothing. Evidence goes to
`.work/hooks/check-<job>.json`: the prompt, the inline settings, the hook runs, the tool calls and
results, the agent's reply and the file deltas (for `observe`, the lines before and added). The
run's raw stream path is listed in `evidencePaths` with that file.

## Limits

- One event on one input. `control` shows that one command was denied by the hook, not that every
  pattern works, that a compound command or a script file is caught, or that the list covers
  what it does not name. A deny list is a floor, not a sandbox.
- The patterns read the command text only. The default `rm` pattern matches `-rf`, `-fr`, `-Rf`,
  `-r -f` and `--recursive --force`, and the `git push` pattern matches `git -C <dir> push`.
  Neither catches an encoded command (`echo <base64> | base64 -d | sh`), a command wrapped in an
  interpreter (`python -c`, `node -e`), a script file that runs the command, or a variable that
  holds part of it.
- `enrich` shows the hook delivered the file and the agent could repeat a line, not that the
  agent acts on it, that a resumed or compacted session reloads it, or that a large file fits
  what Claude Code accepts from a hook.
- `observe` covers one successful Bash call. Failed calls, other tools, concurrent calls and line
  order are not tested. `PostToolUse` fires for completed calls only.
- `handoff` holds a session once. `Stop` fires at the end of every turn, so in an interactive
  session the gate is met at the end of the first turn and later turns pass without updating the
  file; the check runs one turn, where the first stop is the end of the session. The second stop
  of a turn is always allowed, so an agent that ignores the reason can still end (the check
  reports `failed`). The check shows the file was written, not that it is accurate or that the
  next session reads it. Observed on Claude Code 2.1.316: `Stop` fires in `-p` mode, exit 2
  continues the agent with stderr as the reason, and the hook appears in the stream with
  `--include-hook-events`.
- A change to the hook entry itself shows as missing (the identity is event, matcher and command),
  so it is `not-established`, not `failed`. Only a changed script is `failed`.
- Settings are inline for the run, so hooks in the user's own settings do not take part.
