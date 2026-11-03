# Harness Studio walkthrough: a compose target

Part of the [Harness Studio](../README.md) documentation. The [quick start](quick-start.md)
is the short version of this walkthrough, against a scratch repo with no runtime.

The routes are called in this order. The examples assume the `HS` and `TOKEN` variables from
[Install and run](install.md). Status codes and refusal shapes are listed in
the [API reference](api.md).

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

## Deciding, then generating

The browser UI orders the same steps as a guide. For each component the panel has four tabs:

1. **Learn** describes the problem and lists the decisions to make, under "Decide before you
   generate". Each decision is a question, why it matters, the options when it is a pick, and
   the default when one exists. For Local Validation they are: how the studio runs the repo,
   what proves the app answers, which tool must work, and which harmless request travels the
   dependency chain.
2. **Generate** holds the settings as JSON. With nothing saved, the editor starts from an example
   built for the repo, and "Reset to example" brings it back. Save settings checks that the text
   is valid JSON and then sends it; the server's refusal, if any, is shown as written.
   "Preview changes" then shows a diff of every file.
3. **Write** is the approval in Generate: the files are written only when you approve, and not
   if one changed since the preview.
4. **Evaluate** runs the live check and shows what it observed and what it could not prove.

The steps below are the API calls behind this flow.

## 1. Detect a draft config (read tier)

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

## 2. Confirm the config (write tier)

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
- `studioPath` must be the absolute path of the sibling `<repo-dir>_studio`, or of
  `<repo-dir>_studio_2`, `_3` and so on; anything else or a path inside the repo is a 400. A new
  target must name the first free one, which detection proposes: when `<repo-dir>_studio` already
  exists, the draft says `<repo-dir>_studio_2`, and confirm refuses a taken folder naming the free
  one. A replaced target keeps the folder it has.
- `usage` is `run-from-studio` or `copy-into-repo`.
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

Confirm creates the studio folder (`<repo>_studio`, or the numbered one the draft named) and
`.work/` inside it, writes the
authoritative config to `~/.harness-studio/targets/<id>.json`, and writes the mirror to
`<studio>/.work/harness-studio.json`. Nothing under the repo is written, and the repo need not
be a git repository.

## Build all (write tier)

After the config is stored, one preview and one write can cover several components. This is the
route pair behind the Build page.

```bash
curl -s "$HS/api/build/plan" -H 'content-type: application/json' \
  -H "x-harness-token: $TOKEN" \
  -d '{"targetId": "example-app", "components": ["local-validation", "hooks"]}' | tee build.json
```

The response is one plan with a diff for every changed path. Components that edit the same
file share one change. A chosen component with no saved settings stops the plan, and the
error names it. Review `diffs`, then write the whole build by plan id:

```bash
BUILD=$(jq -r .id build.json)
curl -s "$HS/api/build/apply" -H 'content-type: application/json' \
  -H "x-harness-token: $TOKEN" \
  -d "{\"targetId\": \"example-app\", \"planId\": \"$BUILD\"}"
```

If any file changed since the preview, the whole build is refused and nothing is written.
`GET /api/targets/:id/build` returns the recommendations the page shows. The next steps plan
and apply one component at a time, which is still available. See [Guided build](build.md).

## 3. Plan a component (write tier)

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

## 4. Apply the plan (write tier)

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

| Reason                                                                     | When                                               |
| -------------------------------------------------------------------------- | -------------------------------------------------- |
| `unknown plan id`                                                          | No pending plan with that id for this target.      |
| `"<path>" changed since plan <id> was made; regenerate and review again`   | A base file changed after planning.                |
| `plan was made for <old>, but target <id> now writes to <new>; plan again` | The target's studio folder changed after planning. |
| `plan id mismatch: changes were altered`                                   | The plan's id no longer matches its changes.       |

A refused apply writes nothing and keeps the plan; a successful apply forgets it.

## 5. Lab runtime (run tier)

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
  For `no-runtime`, start is refused: nothing is managed, so use `status`.
- `stop` stops only the recorded run, in a `lab-stop` job, then removes the record. For
  `no-runtime`, stop is refused for the same reason.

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
[label-scoped teardown](safety.md).

## 6. Evaluate (run tier)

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
  "evidencePaths": ["/absolute/path/to/example-app_studio/.work/results/local-validation.json",
                    "/absolute/path/to/example-app_studio/.work/setup-record.md"],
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

## 7. Jobs: stream and cancel

```bash
curl -N "$HS/api/jobs/$JOB"
```

The response is `text/event-stream`. The first event is the job snapshot
(`{ id, kind, state, events, startedAt, ... }`), each later event is `{ at, message }`, and
the stream closes after the final `job <state>` event (immediately if the job has already
settled). Job states are `running`, `done`, `error` and `cancelled`. The GET is read tier. The
same state is persisted in `<studio>/.work/jobs/<id>.json`.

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
