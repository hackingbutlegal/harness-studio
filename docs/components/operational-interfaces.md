# Operational Interfaces

Part of the [Harness Studio](../../README.md) documentation. Spec component 3. It depends on
[Local Validation](../generated-files.md), whose `lab-up`, `readiness` and `stop` scripts its
justfile also names.

Operational Interfaces turns the commands you keep retyping into named recipes, lists them in
the agent instruction file, and adds a `status` view recipe that prints each component's state
from `.work/results/*.json`. The Studio UI and the `.work/` files are two interfaces over one
source of truth, the files, and the UI must never hold data the files do not.

## Config

Stored in the app-owned target config under `components["operational-interfaces"]`:

```json
{
  "commands": [
    {
      "name": "changes",
      "command": "git status --short",
      "description": "List changed files",
      "safe": true
    },
    {
      "name": "logs",
      "command": "docker compose logs --tail 50 api",
      "description": "Show the last 50 API log lines"
    }
  ]
}
```

| Field         | Rule                                                                                          |
| ------------- | --------------------------------------------------------------------------------------------- |
| `commands`    | At least one.                                                                                 |
| `name`        | A lowercase letter, then lowercase letters, digits or `-` (40 at most); unique.               |
| `command`     | Plain argv, split like readiness probe commands: quotes group words; no pipes, globs, `$VAR`. |
| `description` | One line of text for the instruction block, the script and the justfile.                      |
| `safe`        | `true` only for a read-only, harmless command: the live check runs it. Omitted means `false`. |

Proposed settings: when detection found `test`, `lint`, `typecheck` or `build` scripts in
`package.json`, each becomes a recipe run with the detected package manager (`pnpm`, `npm` or
`yarn`, from a root lock file). Only `test`, `lint` and `typecheck` are marked safe.
The recipe's name and command are tagged `detected`; its description and `safe` flag are
`default`. Other scripts, such as `dev`, are not proposed. With the `compose` adapter a `logs`
recipe that tails container logs is added before `build`; with `no-runtime` there are no
containers, so it is not. Without detected scripts, or when no package manager was detected (no root lock file, or the
file listing failed), the proposal is `test` and `build` (plus
`logs` on `compose`), all `default`. Local Validation's `status`, `readiness` and `stop` recipes
are generated either way.

The names `status`, `lab-up`, `readiness`, `stop` and `gh-fact`, and names starting with
`filter-` or `scan-`, are reserved because other generated scripts use them (Context
Management writes `scripts/filter-<name>.sh`, Deterministic Tools `scripts/scan-<id>.sh`). A
command or description containing a `harness-studio` marker is
rejected. Planning without this entry fails with a 400 that shows an example.

A safe command runs in the target checkout with that repo's own config and tools. A command
that names a repo file, such as `./x.sh` or `make`, runs that repo's code. Git honors the
repo's `.git/config` beyond `core.fsmonitor`, which is the only setting the check turns off.
Mark a command `safe` only if you would run it by hand in that checkout.

### Proposing settings with Claude

The proposal prompt has Claude Code read the `package.json` scripts, a justfile, Makefile or
Taskfile, the CI workflows, the README, CONTRIBUTING and `scripts/` first, then propose this
block. The answer is capped: at most 6 commands; a name at most 24 characters, a command at most
80, a description at most 60.

## What gets generated

| Path                     | Content                                                                                                        |
| ------------------------ | -------------------------------------------------------------------------------------------------------------- |
| `<agentInstructionFile>` | A marker block `<!-- harness-studio:operational-interfaces -->`, replaced in place.                            |
| `scripts/<name>.sh`      | `REPO_ROOT='<repoPath>'`, `cd "$REPO_ROOT"`, then `exec` the command's argv, each token single-quoted, `"$@"`. |
| `scripts/status.sh`      | The view: `node -e` with a constant snippet that reads `.work/results/*.json` beside the script.               |
| `justfile`               | One recipe per script, plus `status`, `lab-up`, `readiness` and `stop`.                                        |

Each command script runs the same argv the app's tokenizer produces, with no shell expansion,
and passes extra arguments on, in the target repo by its absolute path. The view stays in the
studio folder, where `.work/` is, and prints `<component> <state> <ranAt>` per result file in
file-name order, `<file> unreadable: not a result record` for a file that is not one (then
exits 1), or `no results: ...` when there are none. Control characters in a record become
spaces, so each record stays on one line.

Every justfile recipe only runs `bash scripts/<name>.sh`; the app never reads the justfile. The
justfile is always generated: it lives in the studio folder, which holds no justfile of the
user's own, so a justfile the repo has is never touched.

The instruction block lists each recipe with its description and command, says whether the
live check runs it, states the one-source-of-truth rule, and says what the check does and does
not prove.

## Live check

Evaluate first checks that the component is built, then compares every generated file
(scripts, justfile and the marker block) in the studio folder with what the app-owned config
generates now. Nothing runs if any file differs. Otherwise it runs, with the repo as working
directory, `$0` set to the recipe's path in the studio folder, and a 30 second timeout:

1. `scripts/status.sh`, and compares its output with the result files of the five registered
   components: each record's line must appear. A result file that is not a readable record has
   no state to compare, so the view naming it unreadable proves nothing.
2. Each command marked `safe`, from its recipe. It must exit 0.

Recipes run as `env <guard> bash -c <approved content> scripts/<name>.sh`: the content that
passed the comparison, so the file cannot change between the check and the run. The guard is
`GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.fsmonitor GIT_CONFIG_VALUE_0=false`, so a git the
recipe runs never starts a monitor program named in the target's config. Each run's full output
is written to `.work/operational-interfaces/<name>.txt`.

| State             | Condition                                                                                                                                                                                                                              |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `established`     | Every file matches, the view names every result record, and every safe command (one or more) exits 0.                                                                                                                                  |
| `failed`          | A generated file differs from what the config generates (named; regenerate and apply), or the view's output lacks a record's line.                                                                                                     |
| `blocked`         | The view could not run (timeout, or an exit other than 0, 1 or 127), or a safe command exited non-zero other than 127. The record keeps the output and a next permitted action.                                                        |
| `not-established` | Not built or no config; no command is marked `safe`; there are no result records to compare the view with; a result file is unreadable; or a program the view or a safe command needs is not installed (`env` not found, or exit 127). |

When several apply, `failed` wins over `blocked`, which wins over `not-established`. If Local
Validation's result is missing or not `established`, the record adds an interpreted line and an
open question saying that recipes needing the running target are unproven; this does not change
the state.

## Limits

- Commands not marked `safe` are checked by content only and never run, so whether they work
  is unproven; the record's limit names them.
- The check does not start the target, and it does not observe an agent choosing a recipe.
- A command removed from the config leaves its old script on disk; delete it by hand.
- The justfile is not exercised: the check compares its content but never runs `just`.
