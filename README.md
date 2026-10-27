# Harness Studio

A local web app that generates Claude harness components into a target repo and then checks
each component (currently only Local Validation) with a live probe that reports what it
observed, not a claim of completion.

**Status:** pre-release, local-only. Plan 1 of 3 is implemented: the component framework and
the Local Validation component, exposed as a JSON API. There is no UI yet.

**Author:** Jackie Singh, Web3 Studios LLC. **License:** [MIT](LICENSE). Based on the
_Harness Engineering for Vulnerability Research_ workshop by Graham Helton and Ryan Basden
(see [Acknowledgments](#acknowledgments)).

## Contents

- [What it does and why](#what-it-does-and-why)
- [Readiness outcomes](#readiness-outcomes)
- [Requirements](#requirements)
- [Install and run](#install-and-run)
- [Quick start: a first evaluate in four calls](#quick-start-a-first-evaluate-in-four-calls)
- [Walkthrough: a compose target](#walkthrough-a-compose-target)
- [API reference](docs/api.md)
- [What gets generated](#what-gets-generated)
- [Safety model](#safety-model)
- [Architecture and project layout](#architecture-and-project-layout)
- [Development](#development)
- [Troubleshooting](#troubleshooting)
- [Roadmap and known limitations](#roadmap-and-known-limitations)
- [Contributing](#contributing)
- [Reporting a security issue](#reporting-a-security-issue)
- [License](#license)
- [Acknowledgments](#acknowledgments)

## What it does and why

Agent-assisted vulnerability research fails in predictable ways. The most common one is
"started is not working": an agent reports the app is up because a container exists or a
health URL returns HTTP 200, while a dependency behind it is down. Harness Studio's Local
Validation component exists to catch that. Its readiness check is three probes (the app
answers, a needed tool works, and a harmless normal operation travels the dependency chain),
and an app that answers while the normal operation fails is reported as `blocked`, never as
ready.

The design follows the workshop _Harness Engineering for Vulnerability Research_ by Graham
Helton and Ryan Basden, delivered at the [[un]prompted conference](https://unpromptedcon.org)
in October 2026, and its companion book,
[harness-engineering-workshop-book](https://github.com/grahamhelton/harness-engineering-workshop-book).
The workshop describes harness components that make a research method explicit and
inspectable. Harness Studio turns a component into files you can review as a diff, apply to a
real repo, and verify live. Observations, interpretations and open questions are kept in
separate sections of every result, and a precisely preserved blocker counts as a good outcome.

The app is target-agnostic: you point it at any repo. The trap it is built to catch is an app
whose health URL returns 200 while its database is down. The repo ships no target configs; the
[walkthrough](#walkthrough-a-compose-target) shows how you would write one.

## Readiness outcomes

Each readiness probe has a kind: `reach` (the app answers), `tool` (a needed tool works) or
`normal-operation` (a harmless operation that exercises the dependency chain).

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

## Requirements

| Tool             | Version                                            | Why                                                                           |
| ---------------- | -------------------------------------------------- | ----------------------------------------------------------------------------- |
| Node.js          | 22.x (`engines.node`, enforced by `engine-strict`) | Runs the app; also used by `scripts/readiness.sh`.                            |
| pnpm             | 10.16 or later (developed with 11.x)               | Package manager. Not pinned by the repo; `minimumReleaseAge` needs 10.16+.    |
| git              | any recent                                         | Tracked-file detection, `target_revision`, and the `.git/info/exclude` entry. |
| curl             | any recent                                         | URL readiness probes, in the app and in `readiness.sh`.                       |
| Docker or Podman | with the `compose` subcommand                      | Only for targets using the `compose` adapter.                                 |
| jq               | any recent                                         | Optional. The examples use it to capture ids from responses.                  |
| python3          | any recent                                         | Optional. Only for the quick-start demo server.                               |

The app needs local filesystem and container access. It runs on your machine only and is not
meant to be deployed to a host.

## Install and run

```bash
git clone https://github.com/hackingbutlegal/harness-studio.git
cd harness-studio
pnpm install
pnpm dev
```

`pnpm install` follows the policy committed in the repo:

| File                  | Setting                   | Effect                                                 |
| --------------------- | ------------------------- | ------------------------------------------------------ |
| `.npmrc`              | `ignore-scripts=true`     | No dependency install scripts run.                     |
| `.npmrc`              | `engine-strict=true`      | Install fails on a Node version outside `22.x`.        |
| `pnpm-workspace.yaml` | `minimumReleaseAge: 1440` | Only versions published at least 24 hours ago resolve. |

All dependencies are pinned to exact versions.

`pnpm dev` runs `next dev -H 127.0.0.1`, so the server listens on loopback only (port 3000 by
default). Use `http://127.0.0.1:3000`, not `http://localhost:3000`: `localhost` can resolve to
`::1`, where nothing listens, even though the auth layer accepts a `localhost` Host header.

On startup the server prints a per-launch token (64 hex characters) to the terminal:

```text
harness-studio token: <64 hex characters>
```

The token changes every time the server starts. Every write or run call must send it in the
`x-harness-token` header, and every POST must send `Content-Type: application/json`. Set two
shell variables, replacing the placeholder with the token from your terminal:

```bash
export HS=http://127.0.0.1:3000
export TOKEN='paste-token-here'
```

## Quick start: a first evaluate in four calls

This uses a scratch git repo, the `no-runtime` adapter (no containers), and a local static
file server, so it needs no Docker and no real target.

In a second terminal, create the target and serve two JSON files from it:

```bash
mkdir -p /tmp/hs-demo/data && cd /tmp/hs-demo && git init -q
echo '{"service": "demo"}' > status.json
echo '{"status": "ok"}' > data/item.json
python3 -m http.server 8000 --bind 127.0.0.1
```

Back in the first terminal, confirm a config, plan, apply and evaluate:

```bash
curl -s "$HS/api/onboard" -H 'content-type: application/json' -H "x-harness-token: $TOKEN" \
  -d '{"confirm": {
    "id": "demo", "repoPath": "/tmp/hs-demo", "label": "demo", "task": "quick start",
    "agentInstructionFile": "CLAUDE.md", "hooksFile": ".claude/settings.local.json",
    "orchestration": {"adapter": "no-runtime", "handle": {}},
    "containerEngine": "docker", "commandAllowlist": ["curl"],
    "readiness": [
      {"kind": "reach", "run": {"url": "http://127.0.0.1:8000/status.json",
        "identityField": "service", "identityEquals": "demo"}},
      {"kind": "tool", "run": {"command": "curl --version"}},
      {"kind": "normal-operation", "run": {"url": "http://127.0.0.1:8000/data/item.json",
        "identityField": "status", "identityEquals": "ok"}}
    ]}}'

PLAN=$(curl -s "$HS/api/plan" -H 'content-type: application/json' \
  -H "x-harness-token: $TOKEN" \
  -d '{"targetId": "demo", "component": "local-validation"}' | jq -r .id)

curl -s "$HS/api/apply" -H 'content-type: application/json' -H "x-harness-token: $TOKEN" \
  -d "{\"targetId\": \"demo\", \"planId\": \"$PLAN\"}"

curl -s "$HS/api/evaluate" -H 'content-type: application/json' -H "x-harness-token: $TOKEN" \
  -d '{"targetId": "demo", "component": "local-validation"}' | jq .state
```

The last call prints `"established"`. Now break the "dependency" while the app still answers:

```bash
mv /tmp/hs-demo/data/item.json /tmp/hs-demo/data/item.json.off
```

Run the evaluate call again. It prints `"blocked"`: the reach probe passes and the
normal-operation probe fails. The full record is in
`/tmp/hs-demo/.work/results/local-validation.json` and `/tmp/hs-demo/.work/setup-record.md`. You can also run the generated check by hand with
`bash /tmp/hs-demo/scripts/readiness.sh`.

## Walkthrough: a compose target

The routes are called in this order. The examples assume the `HS` and `TOKEN` variables from
[Install and run](#install-and-run). Status codes and refusal shapes are listed in the
[API reference](docs/api.md).

| Step | Route                                     | Tier       | Purpose                                        |
| ---- | ----------------------------------------- | ---------- | ---------------------------------------------- |
| 1    | `POST /api/onboard` with `{ repoPath }`   | read       | Detect a draft config                          |
| 2    | `POST /api/onboard` with `{ confirm }`    | write      | Store the confirmed config                     |
| 3    | `POST /api/plan`                          | write      | Plan a component's files and show diffs        |
| 4    | `POST /api/apply`                         | write      | Apply a reviewed plan by id                    |
| 5    | `POST /api/lab`                           | run        | `start`, `status` or `stop` the target runtime |
| 6    | `POST /api/evaluate`                      | run        | Run the component's live check                 |
| 7    | `GET /api/jobs/:id`, `POST /api/jobs/:id` | read / run | Stream a job; request cancel                   |

The examples use a generic self-hosted web app, `example-app`, whose stack is defined in
`deploy/docker-compose.yml`. The paths, URLs and values are examples; adjust them to your
target.

### 1. Detect a draft config (read tier)

```bash
curl -s "$HS/api/onboard" -H 'content-type: application/json' \
  -d '{"repoPath": "/absolute/path/to/example-app"}'
```

Detection walks the repo (depth 4, skipping `.git`, `node_modules`, `.work`, not following
symlinks), lists run-method candidates with their git-tracked status, finds the agent
instruction file (`.claude/CLAUDE.md`, `CLAUDE.md`, `AGENTS.md`, `.cursorrules`, following
`@import` lines), and checks for `podman` and `docker`, preferring `podman`. It never picks
silently between competing run methods; anything uncertain becomes a line in `ambiguities`.

An abridged example response (a real checkout can also list Dockerfile candidates and a
"multiple Dockerfiles" ambiguity):

```json
{
  "repoPath": "/absolute/path/to/example-app",
  "label": "example-app",
  "readiness": [],
  "commandAllowlist": [],
  "agentInstructionFile": "CLAUDE.md",
  "instructionImports": [],
  "hooksFile": ".claude/settings.local.json",
  "containerEngine": "docker",
  "candidates": [
    { "kind": "compose", "path": "deploy/docker-compose.yml", "tracked": true,
      "note": "tracked compose file" },
    { "kind": "compose", "path": "deploy/local/docker-compose.yml", "tracked": false,
      "note": "untracked compose file; self-host or local-only stack?" }
  ],
  "ambiguities": [
    "multiple compose files: deploy/docker-compose.yml, deploy/local/docker-compose.yml;
     confirm which run method applies"
  ]
}
```

(The ambiguity string is wrapped here for reading; the API returns it on one line.)

Notes on the draft:

- `id`, `task` and `readiness` are always left for you to fill in.
- With more than one compose file, `orchestration` is omitted. With exactly one, it is
  proposed with `handle.project` set to the compose default (the basename of the directory
  holding the compose file, normalized to compose's naming rules), and an ambiguity line
  says the name is a guess that a top-level `name:` key would override. If no name can be
  derived from the directory, `handle.project` is left out and a line asks you to set it.
  If other run methods
  were also found, another line says `chose compose <file>; other run methods found: <list>;
  confirm`.
- With no run method found, the draft proposes
  `orchestration: { "adapter": "no-runtime", "handle": {} }` and a `no-runtime` candidate noted
  "no run method detected; evaluation runs without a stack".
- Other ambiguity lines you may see: no compose file found (no adapter exists yet for the other
  run methods), an untracked compose file to confirm, no container engine found, and
  unresolved `@import`s.
- If no instruction file exists, the draft proposes `CLAUDE.md` and says it will be created.
  An instruction file or `@import` target that is a symlink or resolves outside the repo is
  not read.
- `hooksFile` defaults to `.claude/settings.local.json`.
- A missing or non-directory `repoPath` makes detection fail with a 500.

### 2. Confirm the config (write tier)

Send the edited draft as a full `TargetConfig` under `confirm`. Save the following as
`example-app-confirm.json`:

```json
{
  "confirm": {
    "id": "example-app",
    "repoPath": "/absolute/path/to/example-app",
    "label": "Example app",
    "task": "Vulnerability research against a locally run, isolated instance",
    "agentInstructionFile": "CLAUDE.md",
    "hooksFile": ".claude/settings.local.json",
    "orchestration": {
      "adapter": "compose",
      "handle": { "file": "deploy/docker-compose.yml", "project": "example" }
    },
    "containerEngine": "docker",
    "commandAllowlist": ["docker", "curl"],
    "readiness": [
      {
        "kind": "reach",
        "run": {
          "url": "https://127.0.0.1:8443/api/status",
          "identityField": "service",
          "identityEquals": "example"
        }
      },
      {
        "kind": "tool",
        "run": {
          "command": "docker compose -p example -f deploy/docker-compose.yml ps"
        }
      },
      {
        "kind": "normal-operation",
        "run": {
          "url": "https://127.0.0.1:8443/api/session",
          "method": "POST",
          "body": "username=harness-studio-probe&password=known-bad",
          "expectStatus": 401,
          "identityField": "error",
          "identityEquals": "bad_credentials"
        }
      }
    ]
  }
}
```

Then send it:

```bash
curl -s "$HS/api/onboard" -H 'content-type: application/json' \
  -H "x-harness-token: $TOKEN" -d @example-app-confirm.json
```

The normal-operation probe sends a known-bad credential and expects the app's own structured
`bad_credentials` error with HTTP 401, rather than only a reachable URL. Whether that reply
depends on the database is something to check against the target, not something Harness
Studio knows. URL probes do not pass curl `-k`, so a self-signed certificate makes the reach
probe fail and the result `not-established`, not `blocked`.

Config rules enforced by the schema:

- `id` starts with a letter or digit, followed by up to 63 letters, digits, `_` or `-`
  (`^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`). `-x` and `_x` are rejected.
- `repoPath` must be an absolute path to an existing directory (a missing one is a 400).
- `orchestration.adapter` is `compose` or `no-runtime`. For `compose`, `handle.file` and
  `handle.project` are required, and a missing one is a 400 at confirm.
- `containerEngine` is `docker` or `podman` (required even for `no-runtime`).
- `agentInstructionFile` and `hooksFile` are non-empty repo-relative paths.
- A readiness probe is either `{ "command": "..." }` or a URL form
  `{ url, identityField, identityEquals, method?, body?, expectStatus? }`. `method` is `GET`
  (default) or `POST`. `body` is allowed only with `method: "POST"` and is sent verbatim with
  curl `--data-raw`, so a leading `@` is not read as a file name. Without `expectStatus`, the probe
  requires a 2xx status; with it, the status must equal `expectStatus`. `identityField` is a
  dotted path into the JSON response that must equal `identityEquals` exactly.
- Probe commands are plain argv: no shell, pipes, globs or `$VAR`. Quotes only group words.

Two fields are stored but not enforced in Plan 1. `commandAllowlist` is only written into the
instruction block's Tools section; command probes can run any program. `hooksFile` is not used
by anything yet.

Response:

```json
{ "stored": { "id": "example-app", "...": "..." }, "notes": [] }
```

Confirm creates `<repo>/.work/`, writes the authoritative config to
`~/.harness-studio/targets/<id>.json`, writes the mirror to `<repo>/.work/harness-studio.json`,
and appends a `.work/` line to the repo's `.git/info/exclude` unless an equivalent line is
already there. If the repo is not a git repository, confirm still succeeds and `notes`
contains `"not a git repository: add .work/ to your ignore rules by hand"`.

### 3. Plan a component (write tier)

```bash
PLAN=$(curl -s "$HS/api/plan" -H 'content-type: application/json' \
  -H "x-harness-token: $TOKEN" \
  -d '{"targetId": "example-app", "component": "local-validation"}' | tee plan.json | jq -r .id)
```

`plan.json` then holds the full response. Example shape (hash values shortened):

```json
{
  "id": "<plan id>",
  "changes": [{ "path": ".claude/CLAUDE.md", "before": "...", "after": "..." }],
  "baseHashes": { ".claude/CLAUDE.md": "<sha256>", "scripts/lab-up.sh": "<sha256>" },
  "diffs": { ".claude/CLAUDE.md": "--- a/.claude/CLAUDE.md\n+++ b/.claude/CLAUDE.md\n..." },
  "unchanged": []
}
```

Planning writes nothing. `diffs` holds a unified diff for each file that would change; paths
whose content would stay the same are listed in `unchanged` instead. The plan is kept in
server memory for step 4. `component` is currently only `local-validation`.

### 4. Apply the plan (write tier)

```bash
curl -s "$HS/api/apply" -H 'content-type: application/json' -H "x-harness-token: $TOKEN" \
  -d "{\"targetId\": \"example-app\", \"planId\": \"$PLAN\"}"
```

```json
{
  "applied": [
    ".claude/CLAUDE.md",
    "scripts/lab-up.sh",
    "scripts/readiness.sh",
    "scripts/stop.sh",
    ".work/setup-record.md"
  ]
}
```

`applied` lists only files whose content changed; a file whose planned content equals its
current content is not written. Running plan and apply again with no changes applies nothing.

Refusals (status 200):

| Reason                                                                          | When                                            |
| ------------------------------------------------------------------------------- | ----------------------------------------------- |
| `unknown plan id`                                                               | No pending plan with that id for this target.   |
| `"<path>" changed since plan <id> was made; regenerate and review again`        | A base file changed after planning.             |
| `plan was made for repo <old>, but target <id> now points at <new>; plan again` | The target's `repoPath` changed after planning. |
| `plan id mismatch: changes were altered`                                        | The plan's id no longer matches its changes.    |

A refused apply writes nothing and keeps the plan; a successful apply forgets it.

### 5. Lab runtime (run tier)

```bash
curl -s "$HS/api/lab" -H 'content-type: application/json' -H "x-harness-token: $TOKEN" \
  -d '{"targetId": "example-app", "action": "status"}'
```

| Action   | Response                                                                          |
| -------- | --------------------------------------------------------------------------------- |
| `status` | `{ "running": false, "detail": "app: running (healthy), db: restarting, ..." }`   |
| `start`  | `{ "running": false, "detail": "start job <jobId> running", "jobId": "<jobId>" }` |
| `stop`   | `{ "running": true, "detail": "stop job <jobId> running", "jobId": "<jobId>" }`   |

- `status` asks the adapter directly. For compose it runs `compose ps --all`; `running` is true
  only if at least one container exists, every container is running and none is unhealthy. For `no-runtime` it runs the first
  configured `reach` probe (`running` is that probe's result), or reports
  `no reach probe configured`.
- `start` records a new run id in the app store, then starts the runtime in a `lab-start` job.
  For `no-runtime`, start does nothing beyond recording the run.
- `stop` stops only the recorded run, in a `lab-stop` job, then removes the record. For
  `no-runtime`, stop does nothing beyond clearing the record.

Capture the job id from `start` to follow it in step 7:

```bash
JOB=$(curl -s "$HS/api/lab" -H 'content-type: application/json' \
  -H "x-harness-token: $TOKEN" -d '{"targetId": "example-app", "action": "start"}' | jq -r .jobId)
```

`start` and `stop` are serialized per target. Refusals (status 200, `refused` is the target id):

- `start` or `stop` while the recorded job is still running:
  `job <jobId> is still running for run <runId>; wait for it to finish`. Lab jobs refuse
  cancel, so you wait.
- `start` when a run is recorded and its job has finished:
  `run <runId> was recorded by job <jobId>, which is <state>; run stop to clear it`
  (`which is unknown` when the job is no longer in memory, for example after a restart).
- `stop` with no recorded run: `no app-started run to stop (adopted resources are never stopped)`.

A `start` that the compose adapter rejects is not an API refusal. The call returns 200 with a
`jobId`, and the job ends in state `error`. The most likely case is a stack you started
yourself: the adapter refuses with
`project "<p>" already has containers; adopt it (status/readiness only) instead of starting`.
The run record stays behind, so the next `start` is refused until you call `stop` to clear it.
Use `status` and `evaluate` against a stack you started yourself, not `start`. See
[label-scoped teardown](docs/safety.md).

### 6. Evaluate (run tier)

```bash
curl -s "$HS/api/evaluate" -H 'content-type: application/json' -H "x-harness-token: $TOKEN" \
  -d '{"targetId": "example-app", "component": "local-validation"}'
```

The call runs the check inline and returns the result record. An example `blocked` record
(output shortened):

```json
{
  "component": "local-validation",
  "state": "blocked",
  "observed": [
    "reach probe ok: {\"version\":\"...\", ...}",
    "tool probe ok: ...",
    "normal-operation probe FAILED: ...",
    "status: app: running (healthy), db: restarting, ..."
  ],
  "interpreted": [
    "app answers (reach ok) while the normal-operation probe fails: a dependency in the chain
     is down; this is a preserved blocker, not a failure of the harness",
    "Next permitted action: inspect the failing service's logs (docker compose logs <service>)
     and re-run readiness after it recovers; do not modify the target."
  ],
  "openQuestions": ["which dependency is down? inspect the container logs"],
  "limit": "...",
  "evidencePaths": ["/absolute/path/to/example-app/.work/results/local-validation.json",
                    "/absolute/path/to/example-app/.work/setup-record.md"],
  "gap": "...",
  "ranAt": "2026-10-27T14:00:00.000Z",
  "targetRevision": "<git HEAD sha or \"unknown\">"
}
```

(Long strings are wrapped here for reading.) In the record, each observed line and the `gap`
are cut to 500 characters; adapter probe output is cut to 4000 characters before that.

Before running probes, evaluate checks that the component is built: the marker block in the
instruction file and the three scripts must exist. If any is missing, the state is
`not-established` with `"component not built: <missing list>; run Generate and apply first"`
and no probe runs.

### 7. Jobs: stream and cancel

```bash
curl -N "$HS/api/jobs/$JOB"
```

The response is `text/event-stream`. The first event is the job snapshot
(`{ id, kind, state, events, startedAt, ... }`), each later event is `{ at, message }`, and
the stream closes after the final `job <state>` event (immediately if the job has already
settled). Job states are `running`, `done`, `error` and `cancelled`. The GET is read tier. The
same state is persisted in `<repo>/.work/jobs/<id>.json`.

```bash
curl -s "$HS/api/jobs/$JOB" -H 'content-type: application/json' \
  -H "x-harness-token: $TOKEN" -d '{"action": "cancel"}'
```

Lab jobs refuse cancellation:

```json
{ "refused": "<jobId>", "reason": "lab jobs cannot be interrupted; wait for the adapter" }
```

The only jobs the API starts in this version are lab jobs, so cancel currently always refuses;
any other job kind would get `{ "ok": true }` and have its abort signal triggered.

## API reference

Status codes: 200 for a result or a safety refusal (`{ "refused", "reason" }`, so check the
body), 400 for invalid JSON or a validation failure, 401 for a token, `Host` or `Origin`
failure, 404 for an unknown job, 415 for a POST without `Content-Type: application/json`, 500
for anything else. The full table, the per-route `refused` values, and how lab job failures
surface are in [docs/api.md](docs/api.md).

## What gets generated

### In the target repo (through plan and apply)

| Path                     | Content                                                                           |
| ------------------------ | --------------------------------------------------------------------------------- |
| `<agentInstructionFile>` | A marker block for Local Validation, replaced in place on later runs (see below). |
| `scripts/lab-up.sh`      | `<engine> compose -p <project> -f <file> up -d` (or a no-op for `no-runtime`).    |
| `scripts/readiness.sh`   | Runs each configured probe in order (see below).                                  |
| `scripts/stop.sh`        | `<engine> compose ... stop` for the stack you started.                            |
| `.work/setup-record.md`  | See the `.work/` table.                                                           |

The instruction file gets a block between `<!-- harness-studio:local-validation -->` and
`<!-- /harness-studio:local-validation -->` with these sections: Runtime, Tools, Expected
readiness result, Boundary, Credentials, Owned resources, Stop conditions. The readiness section
also describes the configured normal-operation probe in words: its method and URL or its
command, the expected status, and the identity field and value. If no normal-operation probe is
configured, it says one should be added and what shape it should take. It ends with the URL
probe options `method`, `body` and `expectStatus`.

`readiness.sh` prints each probe's output and exit code, then
`readiness: <failed> of <total> probes failed`, and exits non-zero if any probe failed.
URL probes use the same curl flags, status rule and JSON identity check as the app; the JSON
check uses `node -e`, so Node must be on `PATH`. With no probes configured it prints
`readiness: no probes configured; readiness cannot be established` and exits 1.

The scripts start with `set -euo pipefail`. `readiness.sh` and the compose versions of
`lab-up.sh` and `stop.sh` then run `cd "$(dirname "$0")/.."`. Every config value is
single-quoted so it is passed as data. They are not marked executable; run them as
`bash scripts/<name>.sh`, as the instruction block says. Containers you start with `lab-up.sh`
are adopted, not owned (see [label-scoped teardown](docs/safety.md)).

### Under `<repo>/.work/` (evidence and state, excluded from git)

| Path                                 | Written by                                                                          |
| ------------------------------------ | ----------------------------------------------------------------------------------- |
| `.work/harness-studio.json`          | Confirm: a human-readable mirror of the config. Never read back to drive execution. |
| `.work/setup-record.md`              | Apply creates it if absent; evaluate overwrites it with the labeled evidence.       |
| `.work/results/<component>.json`     | Evaluate: the result record.                                                        |
| `.work/jobs/<id>.json`               | Job runner: job state, rewritten after each event.                                  |
| `.work/compose-override.<runId>.yml` | Lab start: the override that adds the run label to every service.                   |

The setup record has the sections Observed, Interpreted, Open questions and Limit, plus
`target_revision`.

### Under `~/.harness-studio/targets/` (app-owned)

| Path                | Content                                                               |
| ------------------- | --------------------------------------------------------------------- |
| `<id>.json`         | The authoritative target config. This is the only copy the app reads. |
| `<id>.lab-run.json` | The lab run this app started: `{ runId, startedAt, jobId }`.          |

Only a recorded run is ever stopped.

## Safety model

The target repo is treated as untrusted and every control is enforced on the server: loopback
bind, a per-launch token with read / write / run tiers, `Host` and `Origin` checks, a JSON
content-type gate, app-owned execution config (the in-repo mirror is never read back),
content-addressed two-phase apply, repo path containment with symlink refusal, label-scoped
teardown (adopt vs own), a no-shell process runner with timeouts, and untrusted output treated
as text. Each control is described with its limits in [docs/safety.md](docs/safety.md).

## Architecture and project layout

Next.js (App Router) route handlers for onboard, plan, apply, lab and evaluate are thin: they
check the content type, parse JSON, authorize the tier, and delegate to framework-free handlers
in `src/lib/api/handlers.ts`. Those handlers take their side effects (runner, adapters, store,
repo files, jobs, clock) as injected dependencies, which is how the tests run without Docker.
The jobs route (`src/app/api/jobs/[id]/route.ts`) is the exception: it calls the authorization,
job stream and job runner functions directly, and its GET has no body to check.

```text
src/
  instrumentation.ts       prints the per-launch token when the Node server starts
  app/
    api/                   route files: onboard, plan, apply, lab, evaluate, jobs/[id]
    page.tsx, layout.tsx   placeholder page (the UI is Plan 3)
  lib/
    api/                   handlers, JSON/HTTP mapping, lab actions, SSE stream, repo-confined fs
    adapters/              Adapter interface, compose and no-runtime adapters, readiness probes
    components/            Component interface, registry, local-validation
    config/                TargetConfig schema and the app-owned store under ~/.harness-studio
    evidence/              result record and markdown rendering; process runner, target revision
    fs/                    shared atomic file write
    generation/            marker blocks, unified diffs, content-addressed plan and apply
    jobs/                  in-process job runner with persisted state and subscriptions
    onboarding/            repo walk and draft-config detection
    safety/                session token and request authorization
```

## Development

### Scripts

| Script              | Command                    | Purpose                     |
| ------------------- | -------------------------- | --------------------------- |
| `pnpm dev`          | `next dev -H 127.0.0.1`    | Dev server on loopback      |
| `pnpm build`        | `next build`               | Production build            |
| `pnpm start`        | `next start -H 127.0.0.1`  | Serve the build on loopback |
| `pnpm test`         | `vitest run`               | Run the test suite          |
| `pnpm lint`         | `oxlint --deny-warnings .` | Lint; any warning fails     |
| `pnpm format`       | `oxfmt .`                  | Format in place             |
| `pnpm format:check` | `oxfmt --check .`          | Check formatting            |
| `pnpm typecheck`    | `tsc --noEmit`             | Type check                  |

### Toolchain

- **Tests:** vitest, with `*.test.ts` files colocated with the code under `src/`.
- **Lint:** oxlint with the `typescript`, `import` and `unicorn` plugins, the `correctness`
  category as errors, and these rules: cyclomatic complexity at most 8, at most 100 lines per
  function, at most 5 parameters, and no `../` imports (use the `@/` alias for `src/`).
- **Format:** oxfmt, print width 100.
- **Types:** TypeScript with `strict`, `noUncheckedIndexedAccess`,
  `exactOptionalPropertyTypes`, `noImplicitOverride`, `noPropertyAccessFromIndexSignature`,
  `verbatimModuleSyntax` and `isolatedModules`.

### Testing approach

Tests check behavior through the public functions. Fakes sit at the process and filesystem
boundary: a fake `Runner` stands in for `docker`, `podman` and `curl`, and real files are
written into `mkdtemp` directories. No test needs Docker or a running target. A production
wiring test drives confirm, plan, apply and evaluate against a temporary git repo and a
temporary store root, faking only container and network calls.

### Adding a component

A component implements `Component` from `src/lib/components/types.ts`:

```ts
type GenCtx = { cfg: TargetConfig; readFile: (p: string) => Promise<string | null> };
type EvalCtx = {
  cfg: TargetConfig;
  adapter: Adapter;
  run: Runner;
  readFile: (p: string) => Promise<string | null>;
};

type Component = {
  name: string;
  describe(): string;
  plan(ctx: GenCtx): Promise<GenerationPlan>;
  evaluate(ctx: EvalCtx): Promise<ResultRecord>;
};
```

1. Build `plan` from `FileChange`s with `planChanges` (`src/lib/generation/apply.ts`); use
   `upsertMarkerBlock` for instruction-file sections. `readFile` takes repo-relative paths.
2. Make `evaluate` return a `ResultRecord` with separate `observed`, `interpreted` and
   `openQuestions`, a `limit`, and `targetRevision`. If the check cannot observe the
   condition, return `not-established`.
3. Add the name to `COMPONENT_NAMES` and the object to `COMPONENTS` in
   `src/lib/components/registry.ts`. The API validates `component` against that list.

### Adding an adapter

An adapter implements `Adapter` from `src/lib/adapters/types.ts`:

```ts
interface Adapter {
  start(cfg: TargetConfig, runId: string, run: Runner): Promise<StartResult>;
  stop(cfg: TargetConfig, runId: string, run: Runner): Promise<void>;
  status(cfg: TargetConfig, run: Runner): Promise<StatusResult>;
  readiness(cfg: TargetConfig, run: Runner): Promise<ProbeResult[]>;
}
```

1. Run every process through the injected `Runner`; label what `start` creates with
   `runLabel(runId)`, and make `stop` touch only resources carrying that label.
2. Add the name to `ADAPTER_NAMES` (`src/lib/adapters/types.ts`) and the adapter to the map in
   `src/lib/adapters/registry.ts`.
3. Local Validation's script generator (`src/lib/components/local-validation/scripts.ts`)
   handles only `compose` and `no-runtime` and throws for other names, so extend it too.

## Troubleshooting

- **`pnpm install` fails with an engine error.** `engine-strict` refuses any Node outside
  `22.x`. Switch to Node 22 and install again.
- **`pnpm install` cannot resolve a version.** `minimumReleaseAge: 1440` hides versions
  published less than 24 hours ago. Wait, or check that your pnpm is 10.16 or later so the
  setting is understood.
- **401 `token mismatch` after a restart.** The token changes on every launch. Copy the new
  one from the terminal into `TOKEN`.
- **401 `host not loopback`.** You called the API through a LAN IP or hostname. Use
  `http://127.0.0.1:3000`.
- **Connection refused on `localhost`.** `localhost` resolved to `::1`. Use `127.0.0.1`.
- **Port 3000 in use.** Stop the other process, or read the port `pnpm dev` reports and
  update `HS` to match.
- **Every `start` is refused after a failed start.** The run record from the failed job is
  still there. Call `stop` to clear it.

## Roadmap and known limitations

### Roadmap

- **Plan 2:** a Claude Agent SDK runner with scoped settings and budgets, a preserved baseline
  captured at onboarding, an improvement report against that baseline, and the
  agent-dependent components (Memory, Telemetry, Hooks, Skills, Model Routing, Security
  Boundaries).
- **Plan 3:** External Integrations, Context Management, Deterministic Tools, and the UI
  (dashboard, per-component panels, evaluate view) over the existing API.

### Known limitations

- Only the `compose` and `no-runtime` adapters exist. Dockerfile, dev-script, package task and
  Makefile candidates are detected and reported, but cannot be selected.
- Only one component, `local-validation`, is implemented.
- `POST /api/evaluate` runs synchronously in the request; it is not a job.
- Lab jobs cannot be cancelled once started.
- A failed `lab-start` job leaves its run record; `stop` is needed before the next `start`.
- `commandAllowlist` is documentation only, and `hooksFile` is stored but unused.
- Single process: pending plans and the job registry live in memory, so a server restart
  forgets unapplied plans and running jobs (job files on disk remain).
- Lab `stop` removes labeled containers but leaves the networks and volumes `up` created.
- Blocked records do not capture a container log tail.
- The spec's `justfile` wrapper around the scripts is not generated yet.
- A mismatch between the in-repo mirror and the app-owned config is not detected yet; the
  app-owned copy is always used.

## Contributing

1. Create a feature branch; do not push to `main`. Open a pull request that describes what the
   diff does.
2. The repo has no CI, so the local gates are the only check. Run them before committing (the
   commands are in the [Scripts](#scripts) table):

   ```bash
   pnpm test && pnpm typecheck && pnpm lint && pnpm format:check && pnpm build
   ```

3. Commit subjects are imperative, at most 72 characters, one logical change per commit, with
   a type prefix as in the history (`feat:`, `fix:`, `chore:`).
4. New behavior comes with tests, including the error paths the code handles.
5. By opening a pull request you agree that your contribution is licensed under the MIT
   license in [LICENSE](LICENSE).

## Reporting a security issue

Harness Studio runs commands and containers against repos it treats as untrusted, so a flaw in
its safety controls matters. There is no dedicated reporting channel yet. Contact the
maintainer privately instead of opening a public issue, and include the affected file, the
input that triggers the problem, and what happened.

## License

[MIT](LICENSE). Copyright (c) 2026 Jackie Singh (see LICENSE). Contributions are
accepted under the same license.

The workshop book this project is based on is a separate work by its authors and is not
covered by this license; see Acknowledgments.

## Acknowledgments

- **Graham Helton and Ryan Basden**, for the workshop _Harness Engineering for Vulnerability
  Research_, delivered at the [[un]prompted conference](https://unpromptedcon.org) in October
  2026, and its
  [companion book](https://github.com/grahamhelton/harness-engineering-workshop-book). The
  nine harness components, the three-probe readiness check, the observed / interpreted /
  open-questions record format, and the "a preserved blocker is a good outcome" stance all
  come from their work. Harness Studio is an independent implementation of that method and is
  not affiliated with the authors or the conference.
