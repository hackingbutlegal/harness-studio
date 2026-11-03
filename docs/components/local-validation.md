# Local Validation

Part of the [Harness Studio](../../README.md) documentation.

The most common failure in agent-assisted work on a running target is "started is not
working": the agent reports the app is up because a container exists or a health URL returned
HTTP 200, while a dependency behind it is down, and every later finding rests on that. Local
Validation generates the scripts that start, check and stop the target, and a readiness check
of three probes. An app that answers while a normal operation fails is reported as `blocked`,
never as ready.

## Readiness probes

Each probe has a kind. The config needs one of each for readiness to be established.

| Kind               | Question it answers                                           | Example                                                  |
| ------------------ | ------------------------------------------------------------- | -------------------------------------------------------- |
| `reach`            | Does the app answer, and is it the app we mean?               | `GET /api/status` returns JSON whose `service` is `demo` |
| `tool`             | Does a tool the agent needs work?                             | `docker compose ps` exits 0                              |
| `normal-operation` | Does a harmless normal operation travel the dependency chain? | a login with known-bad credentials returns `401`         |

A `reach` probe should check an identity field, not only a status code, so a stray service on
the same port is not mistaken for the target. A `normal-operation` probe should do something the
app does for real users and that fails when a dependency (database, cache, queue) is down, while
doing no harm if it succeeds.

## Config

Local Validation is the one component whose settings live at the top level of the target
config (`orchestration`, `readiness`, `commandAllowlist`, `containerEngine`), confirmed with
`POST /api/onboard`. The walkthrough shows a [complete config](../walkthrough.md) and the
[API reference](../api.md) lists the rules. The Build page and the Generate tab can ask Claude
Code to propose the probes from the repo; the answer is shown as a proposal, never saved on its
own.

## Generated files

`scripts/lab-up.sh`, `scripts/readiness.sh`, `scripts/stop.sh` and `.work/setup-record.md`,
plus a marker block in the agent instruction file. Each is described in
[generated files](../generated-files.md).

## Live check

Evaluate runs every configured probe in order through the app's process runner (no shell) and
records each probe's output and exit code. The command sees the app's environment without the
variables Next.js and pnpm set for the app process (`NODE_ENV`, `PORT`, `INIT_CWD`, `NEXT_*`,
`npm_*`, `PNPM_*`), so a target's test runner behaves as it does from a shell.

| State             | Condition                                                                                    |
| ----------------- | -------------------------------------------------------------------------------------------- |
| `established`     | All three kinds are configured and every probe passed.                                       |
| `blocked`         | At least one reach probe ran, every reach probe passed, and a normal-operation probe failed. |
| `not-established` | Anything else (see below).                                                                   |

`not-established` covers a missing kind, a failing reach or tool probe without the blocked
pattern, no probes at all, and a component that is not built yet. A `blocked` record adds the
adapter status line, a next permitted action, and a limit noting that no log tail is captured
in this version.

`failed` and `not-needed` exist in the result schema; Local Validation does not produce them.

## Limits

- The probes prove what they test and no more. One normal operation shows one dependency path
  works; it says nothing about paths it does not exercise.
- Only the `compose` and `no-runtime` adapters exist. Other run methods are detected and
  reported but cannot be selected.
- A `blocked` record does not capture a container log tail.
- A command probe is killed after 30 seconds. The record then says `TIMED OUT`, the gap leads
  with the time limit, and the next action is a shorter normal-operation command; a full build
  and test run rarely fits. Output is capped at 4,000 characters, keeping the head and the
  last 1,000, and the record keeps 500 with the last 200, so the command's final lines survive.
