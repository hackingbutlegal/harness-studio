# Context Management

Part of the [Harness Studio](../../README.md) documentation.

Some commands an agent runs print far more than the agent needs: container logs, test runs,
JSON listings. The answer to the agent's question is in there, but it is buried in output that
fills the context window. Context Management generates a `jq` or `grep` filter for each such
command, a script that runs the command through the filter, and instructions that tell the
agent to use the script. Each filter declares a predicate that defines "contains the answer",
so the live check is deterministic: the filtered output must be smaller than the raw output
and still satisfy the predicate.

## Config

The settings live in the app-owned target config under
`components["context-management"]`, confirmed with `POST /api/onboard`:

```json
{
  "components": {
    "context-management": {
      "filters": [
        {
          "name": "errors",
          "question": "Which errors did the api log?",
          "command": "docker compose logs --no-color api",
          "filter": { "kind": "grep", "pattern": "ERROR|FATAL" },
          "predicate": { "kind": "contains", "text": "ERROR" }
        },
        {
          "name": "ports",
          "question": "Which ports are published?",
          "command": "docker compose ps --format json",
          "filter": { "kind": "jq", "expr": "[.[].Publishers[]?.PublishedPort]" },
          "predicate": { "kind": "jq", "test": "index(8080) != null" }
        }
      ]
    }
  }
}
```

| Field                 | Rule                                                                     |
| --------------------- | ------------------------------------------------------------------------ |
| `filters`             | At least one, with unique names: each filter gets its own files.         |
| `name`                | Lowercase letters, digits and `-`, at most 40 characters.                |
| `question`            | The question the filtered output must answer.                            |
| `command`             | Plain argv: words and quotes, no pipes, globs or `$VAR`.                 |
| `filter.kind: grep`   | `pattern`: one extended regex, one line (`grep -f` reads one per line).  |
| `filter.kind: jq`     | `expr`: a jq program not starting with `-` (jq reads that as an option). |
| `predicate: contains` | `text` must appear in the filtered output.                               |
| `predicate: jq`       | `jq -e <test>` over the filtered output exits 0. Same `-` rule.          |

Proposed settings depend on the target's runtime. With the `compose` adapter the proposal
filters `docker compose ps` and `docker compose logs`, as above. With `no-runtime` there are no
containers, so it filters `git status --porcelain --branch` and `git log --oneline -20`, which
run in any repo. If detection also found a `test` script and a package manager, a third filter `test-failures` runs
that script with the detected package manager and keeps lines matching `FAIL|✗|Error`; its
command is tagged `detected` and the rest `default`.

The command's first word must be the program. The check runs the command after `env`, which
would read a leading `NAME=value` as a variable, so a first word containing `=` is refused.

`POST /api/plan` without this entry answers 400 with an example entry.

### Proposing settings with Claude

The proposal prompt has Claude Code read the `package.json` scripts, the test runner config for
reporters, the compose service names, the logging setup and the CI steps first, then propose
this block. The answer is capped: at most 4 filters; a name at most 24 characters; question,
command, jq program and grep pattern at most 80 each; predicate text and test at most 40.

## What gets generated

| Path                       | Content                                                 |
| -------------------------- | ------------------------------------------------------- |
| `<agentInstructionFile>`   | A `context-management` marker block, replaced in place. |
| `filters/<name>.grep`      | The grep pattern, for `grep -E -f`.                     |
| `filters/<name>.jq`        | The jq program, for `jq -c -f`.                         |
| `scripts/filter-<name>.sh` | Runs the command and pipes its stdout into the filter.  |

The instruction block lists, for each filter, the question, the script to run instead of the
raw command, what the filter keeps, and the predicate that defines the answer. It ends with
what the check proves and what it does not.

Each script starts with `set -euo pipefail`, records its own parent folder as `STUDIO_ROOT`
(where the filter file is), runs `REPO_ROOT='<repoPath>'` and `cd "$REPO_ROOT"` so the command
runs in the target repo, exports
`GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.fsmonitor GIT_CONFIG_VALUE_0=false` (the guard the
app's own git calls use), then runs the command with every word single-quoted, so nothing is
expanded, piped into the filter read from `"$STUDIO_ROOT"/filters/<name>.<kind>`. stderr is not filtered. A grep script treats grep's exit 1 (no line matched) as an
empty answer. Otherwise the script exits non-zero when the command or the filter fails, and
what was printed is still filtered. jq runs with `-c`, so the filtered output is compact JSON
that a jq predicate can test.

## Evaluate

1. If the config entry, the marker block or any generated file is missing, the result is
   `not-established` with `component not built: ...; run Generate and apply first`. Nothing
   runs except `git rev-parse`.
2. The marker block and the filter files in the studio folder are compared with what the
   config generates now; a difference makes the
   component `failed`, and the filters are still checked. If the config cannot generate the
   block (a value contains a harness-studio marker, which plan refuses too), the result is
   `not-established` naming that error, and nothing runs except `git rev-parse`.
3. `jq --version` and `grep --version` run once each, for the tools the filters need.
4. For each filter, the filter file and the script on disk are compared with what the config
   generates now. A difference is drift: the filter is `failed` and its command is not run.
5. Otherwise the app runs the command itself as argv (cwd the repo, 60 second timeout), never
   the repo script, as `env <guard> <argv>` with the same three assignments the script
   exports, so a git it runs in the repo never starts a `core.fsmonitor` program from the
   repo's `.git/config`. stdout is saved to `.work/context/<name>.raw.txt`.
6. The filter from the config runs over that file (`grep -E -e <pattern> <file>` or
   `jq -c <expr> <file>`), under the same `env`, and its output is saved to
   `.work/context/<name>.filtered.txt`.
7. The predicate is checked on both files: `contains` in the app, `jq -e <test> <file>` under
   the same `env` for jq.

The record lists, per filter, the question, the command's exit code and stderr size, raw and
filtered bytes and lines, the predicate on both outputs, and the first 500 characters of the
filtered output. Process output in the record is cut to 500 characters.

## Outcomes

Per filter:

- `established`: the filter ran, its output is smaller than the raw output, and the predicate
  holds on it.
- `failed`: the generated files drifted; or the filtered output is not smaller; or the
  predicate holds on the raw output but not on the filtered output (the filter cut the answer
  or errored).
- `blocked`: the command exited non-zero (a timeout included) and neither output holds the
  answer. The record keeps its stderr and names the next permitted action.
- `not-established`: the predicate does not hold even on the raw output or cannot be evaluated
  there, or a needed tool (`jq`, `grep`) is not installed. Also when the command, the filter or
  the jq predicate did not start (`env` exit 127, or the process could not be spawned): the
  check observed nothing, so this is not `blocked`. The rest of that filter is skipped. The
  same holds when `.work/context/<name>.raw.txt` or `.filtered.txt` cannot be written; the
  record names the path and the error.

A command that exits non-zero while its output holds the answer, such as a test run that
reports failures, is judged on the filter alone.

The component is `failed` if any filter failed or the marker block drifted, else `blocked` if
any filter is blocked, else `not-established` if any filter is, else `established`. The gap
names the filter that decided the state.

## Limits

- Each filter is checked against one run of its command. A pass does not show the filter
  keeps the answer for later output.
- The predicate defines the answer. A pass shows the filter kept what the predicate tests, not
  everything the question needs.
- Only a `contains` predicate failing on the raw output shows the command lacked the answer. A
  jq test written for the filtered shape may not apply to the raw output, so that case is
  reported as unknown rather than as "never contained".
- stderr is measured but not filtered or tested; an answer that only appears on stderr is not
  seen.
- The command runs as configured. If it names a file in the repo (for example `./gradlew`),
  that file runs as it is on disk; nothing compares it with an approved version.
- The guard turns off only `core.fsmonitor`. A git command still honors the rest of the repo's
  `.git/config`, and some of that config names programs to run: for example `diff.external`
  runs a program for `git diff`, and a textconv driver runs one for `git diff` and
  `git log -p`. Configure a git command only for a repo whose config you trust.
