# Harness Studio API reference

Part of the [Harness Studio](../README.md) documentation.

## Routes

| Route                                                      | Tier       | Body or query                                 | Returns                                                             |
| ---------------------------------------------------------- | ---------- | --------------------------------------------- | ------------------------------------------------------------------- |
| `POST /api/onboard`                                        | read       | `{ repoPath }`                                | The detected draft config                                           |
| `POST /api/onboard`                                        | write      | `{ confirm, replace? }`                       | `{ stored, notes }`, or a refusal when the id is stored             |
| `POST /api/plan`                                           | write      | `{ targetId, component }`                     | The plan with a unified diff per changed path                       |
| `POST /api/apply`                                          | write      | `{ targetId, planId }`                        | `{ applied }` or a refusal                                          |
| `POST /api/build/plan`                                     | write      | `{ targetId, components }`                    | One plan for those components, with a diff per changed path         |
| `POST /api/build/apply`                                    | write      | `{ targetId, planId }`                        | `{ applied }` or a refusal for the whole build                      |
| `POST /api/lab`                                            | run        | `{ targetId, action }`                        | Status, plus a `jobId` for `start` and `stop`                       |
| `POST /api/evaluate`                                       | run        | `{ targetId, component }`                     | The result record                                                   |
| `POST /api/evaluate-all`                                   | run        | `{ targetId, only? }`                         | The summary, `ranAt`, `targetRevision`, `reportPath` and `skipped`  |
| `POST /api/baseline`                                       | run        | `{ targetId, action, model?, maxBudgetUsd? }` | `{ jobId, detail }` or a refusal                                    |
| `POST /api/code-graph`                                     | run        | `{ targetId }`                                | `{ jobId, detail }` or a refusal                                    |
| `POST /api/settings-proposal`                              | run        | `{ targetId, component }`                     | `{ jobId, detail }` or a refusal                                    |
| `POST /api/auto-build`                                     | run        | `{ targetId, model?, components? }`           | `{ jobId, detail }` or a refusal                                    |
| `GET /api/jobs/:id`, `POST /api/jobs/:id`                  | read / run | `{ action: "cancel" }` for POST               | Server-sent events; cancel result                                   |
| `GET /api/targets`                                         | read       |                                               | `[{ id, label, repoPath, studioPath, task }]`, or `{ id, error }`   |
| `GET /api/targets/:id`                                     | read       |                                               | `{ config, components, summary, baseline, claude, codeGraph }`      |
| `DELETE /api/targets/:id`                                  | write      | `{}`                                          | `{ removed, studioPath }`, or a refusal while a lab run is recorded |
| `GET /api/targets/:id/file?path=.work/...`                 | read       | `path` must start with `.work/`               | `{ path, content, truncated }`, at most 256 KiB of text             |
| `GET /api/targets/:id/build`                               | read       |                                               | `{ targetId, repoPath, label, task, facts, components }`            |
| `GET /api/targets/:id/settings-proposal-prompt?component=` | read       |                                               | `{ component, prompt, codeGraph: { available, reason } }`           |

`component` is one of `local-validation`, `external-integrations`, `operational-interfaces`,
`context-management`, `deterministic-tools`, `memory`, `hooks`, `telemetry`, `skills`,
`model-routing` or `security-boundaries`.

**Build view.** `GET /api/targets/:id/build` returns `facts` (one sentence about what detection
found) and `components`, one per component in build order. Each entry has `recommendation`,
`decisions`, `schema` (JSON Schema of the settings, `null` for none), `saved` (stored settings,
`null` when unset), `proposal`, `agentProposal` (the verified record of the last Claude
proposal, `null` when none; `agentProposalError` says why a file on disk is not shown) and
`missing`. The target view's `components` carry the same two fields.

**Build.** `POST /api/build/plan` takes `components`, a non-empty list of component names, and
returns the same shape as `/api/plan` plus `components`: for each requested component, in
dependency order, the paths it changes. Every requested component except `local-validation`
needs saved settings in the target config; the first one without them is a 400 that names it.
Components are planned in dependency order and each reads the files as the earlier ones would
leave them, so two components that edit `CLAUDE.md` or the hooks file add to one change whose
`before` is the file on disk. `POST /api/build/apply` applies a stored build plan exactly as
`/api/apply` does: every base hash is checked before the first write, and one changed file
refuses the whole build.

**Evaluate all** evaluates every built component in dependency order, lists a component that
is not built without running it, records a component whose evaluation throws as
`not-established` with the error, and writes `.work/evaluation-YYYY-MM-DD.md` (UTC date; a
later run that day replaces it). The summary holds one row per component, the count per state,
the top gap (the gap on the component with the most dependents, then the most severe state)
and the baseline lines, which say "not measured" until a baseline is captured. With
`only: "unresolved"` (the one accepted value; anything else is a 400) it runs only the built
components whose verified stored state is not `established` or `not-needed`, still in
dependency order, and also runs a component whose dependency ran in the same pass; the others
keep their stored result, are listed in `skipped` (always present, empty without `only`), and
the report names them on a `not_rerun:` line with when each last ran.

**Baseline** `action` is `capture` or `compare`; `model` is a model alias and `maxBudgetUsd` a
positive number, both for capture only. Each starts a job (`baseline-capture` or
`baseline-compare`) whose progress streams from `/api/jobs/:id`. Refusals: Claude Code
unavailable, a model outside the `baseline-survey` band, a budget over $5, a baseline job
already running for the target, and for compare no complete verified baseline or a model or
budget in the body. See [baseline.md](baseline.md).

**Code graph** starts the `code-graph-index` job: when the clone at
`<repo>_studio/.code-graph/src` holds no index record or its `lastCommit` is not the repo's
HEAD, the app makes or updates that shared clone (`git clone --shared`, then a detached
checkout of HEAD) and runs its pinned `gitnexus analyze --index-only` inside it; nothing in
the repo changes. When the record already names HEAD the job only reports that. Progress
streams from `/api/jobs/:id`; a failed git command or `analyze` ends the job in the `error`
state with its first error line, as does a symlinked `.code-graph/` or a repo without a
commit. The one refusal is an index job already running for the target. Cancelling the job
does not stop a running `analyze`. See [safety.md](safety.md#code-graph).

**Settings proposal** starts the `settings-proposal` job for one component: it brings the
code graph up to date (the same step as `/api/code-graph`), queries it for the component's
concepts, builds the prompt, runs Claude Code once on the floor of the `settings-proposal`
band (sonnet by default) with a $0.50 budget, a five minute timeout, the tools Read, Glob and
Grep, `--safe-mode`, `--restricted` and the envelope `{ settings, observed, assumptions,
open_questions }` as structured output, validates `settings` with the component's zod schema
and its cross-checks, and writes `.work/settings-proposal/<component>/record.json` plus its
hash in the app store. The config is never written; the user saves through `/api/onboard`.
Progress streams from `/api/jobs/:id`. Refusals: a proposal job for that component or an
index job for the target still running, a component without settings, Claude Code
unavailable. A run that returns no usable settings still leaves a record with
`settings: null` and `note`. The prompt route returns the copy variant of the same prompt
for the user's own Claude Code session; it queries an existing index and never indexes.
`component` other than a known name is a 400.

**Automated build** starts the `auto-build` job: it brings the code graph up to date once,
then for every recommended component (`include` is not `no`) in build order, skipping those
with saved settings, runs a settings proposal whose prompt also carries a capped summary of
the settings saved so far, saves a proposal that validates through the same config path as
confirm, leaves an invalid one as a proposal, and finally plans the files of every component
with settings together and writes them (each path with its added and removed line counts in
the log). `model` must sit in the `settings-proposal` band; the default is opus, with a
per-component budget of $1 (sonnet: $0.50). Refusals: another automated build, proposal or
index job on the target, a model outside the band, Claude Code unavailable. Cancelling stops
before the next component and skips the file write. The target view's `autoBuild` field
lists the models in the band and the default. `components`, a non-empty list of component
names, limits the job to those components in build order with the same model and budget per
component; a name that is not a component, or one whose `include` is `no` for the target, is
refused, and `detail` and the job's first log line name the components.

Its events carry an optional `meta` object beside `message`, so the page can show the run as
stages: `{ kind: "step", component, title, index, total, state, detail?, costUsd? }` with
`state` one of `proposing`, `saved`, `kept` or `left`, once per component transition, and
`{ kind: "phase", phase, detail?, costUsd?, written? }` with `phase` one of `indexing`,
`planning`, `writing` or `done`. `costUsd` is the spend so far. Other jobs emit no `meta`.

**Confirm** stores the config under `~/.harness-studio/targets/<id>.json`. Two fields name
where the app writes and how the result is used: `studioPath`, the absolute path of the
sibling folder `<repo-dir>_studio`, or `<repo-dir>_studio_2`, `_3` and so on when the earlier
ones already exist (detection proposes the first free one; a new target naming a folder that
exists is refused with the free one, and a replaced target keeps the folder it has), which
confirm refuses in any other form or inside the repo; and `usage`, `run-from-studio` (start Claude Code in
the studio folder with `--add-dir <repo>`) or `copy-into-repo` (the user copies approved files
into the repo; checks prove the studio copy only). Confirm creates the studio folder and its
`.work/`, writes the authoritative copy, then the mirror `<studio>/.work/harness-studio.json`,
which is never read back. Nothing under `repoPath` is written. A stored config without the
two fields is listed by `GET /api/targets` with an `error`; onboard it again.

**Target view** returns the whole config, `studioPath` and `usage` included, and reads each
component's `.work/results/<component>.json` under the studio folder; a result that is not
valid JSON or not a valid record is shown as `resultError`, never trusted. `baseline` holds
the verified baseline and comparison (or `error` when a file is untrusted), the models a
capture may use and the files to open; `claude` is `{ available, version, reason }`;
`codeGraph` is `{ status, indexedCommit, indexedAt, nodes, processes, headCommit, reason }`
with `status` one of `missing`, `stale` or `current` (the index record's `lastCommit`
against HEAD) and `reason` set when a record exists but cannot be read. The only processes the
view runs are the Claude Code availability check and `git rev-parse HEAD`.

## Detected facts

The onboard draft carries a `detected` object, and confirm stores it in the target config
(`~/.harness-studio/targets/<id>.json`). Detection records it once; nothing reads the repo for
these facts later, and re-detecting replaces it. It does not change which commands run.

| Field             | Meaning                                                                               |
| ----------------- | ------------------------------------------------------------------------------------- |
| `packageScripts`  | The string `scripts` of the root `package.json`; empty when there is none             |
| `packageManager`  | `pnpm`, `npm` or `yarn` from a root lock file, else `none`                            |
| `languages`       | Up to five languages by tracked file count, from file extensions                      |
| `languageDirs`    | Per language, the top-level directory with most of its tracked files; `.` is the root |
| `runMethod`       | The chosen orchestration's adapter; if none was chosen, the first run method found    |
| `instructionFile` | The instruction file path and whether it existed at detect time                       |
| `tools`           | `semgrep` and `just`: whether `<tool> --version` exited 0                             |
| `originRemote`    | The `origin` remote URL, or `null` when there is none                                 |
| `detectedAt`      | ISO timestamp of the detection                                                        |

## Response mapping

| Status | Body                                                   | When                                                         |
| ------ | ------------------------------------------------------ | ------------------------------------------------------------ |
| 200    | handler result                                         | Success, and also a handler-level refusal (see below).       |
| 400    | `{ "error": "..." }`                                   | Invalid JSON, a validation failure, or a bad confirm config. |
| 401    | `{ "refused": "unauthorized", "reason": "..." }`       | Token, `Host` or `Origin` check failed.                      |
| 404    | `{ "error": "..." }`                                   | Unknown job id, target id or `.work/` file.                  |
| 415    | `{ "error": "content-type must be application/json" }` | POST without a JSON `Content-Type`.                          |
| 500    | `{ "error": "..." }`                                   | Any other failure.                                           |

Details:

- **400.** A body that is not JSON gets the fixed message `request body must be valid JSON`.
  Onboard detection refuses a relative `repoPath` and asks for an absolute one, and refuses a
  `repoPath` that does not exist or is not a directory. A validation failure names the route
  and each failing field. Confirm also returns 400 for a missing `repoPath` directory, a
  `studioPath` that is not the sibling `<repo-dir>_studio` or a numbered `<repo-dir>_studio_n`,
  a replaced target's `studioPath` that differs from the stored one, or a compose
  `handle` missing `file` or `project`.
- **401.** Missing or wrong token, a non-loopback `Host`, a missing `Host` on a write or run
  call, or a non-loopback `Origin`.
- **404.** An unknown `targetId` on every route, GET or POST, with `onboard it first`.
- **500.** Anything else, for example a stored config that is not valid JSON.

## Refusals

Confirm refuses an id that is already stored, with `refused` set to the id, unless the body
carries `replace: true`. The Targets page form never sends `replace`; the Generate tab sends
it when it saves a component's settings to the target it is editing.

Refusals from the safety rules (stale plan, a plan made for another studio folder, run
already recorded, nothing to stop, lab job cancel) are returned with status 200 as `{ "refused": "<value>", "reason": "..." }`, so check
the body, not only the status. `<value>` depends on the route: the plan id or a file path for
apply, the target id for lab and baseline, the job id for jobs.

Failures inside a lab job (the compose adopt guard, a compose error, a timeout) are not
`refused` bodies. They show up as the job's `error` state, in the job stream and in
`.work/jobs/<id>.json`.
