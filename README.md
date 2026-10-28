# Harness Studio

A local web app that generates Claude harness components for a target repo, into a studio
folder next to it, and then checks each component with a live probe that reports what it
observed, not a claim of completion. The repo itself is only read.

**Status:** pre-release, local-only. The component framework, all eleven components, the
preserved baseline and a desktop browser UI are implemented. The six agent-dependent checks
drive your installed Claude Code headlessly (see [Requirements](#requirements) and
[Roadmap](#roadmap)).

**Author:** Jackie Singh, Web3 Studios LLC. **License:** [MIT](LICENSE). Based on the
_Harness Engineering for Vulnerability Research_ workshop by Graham Helton and Ryan Basden
(see [Acknowledgments](#acknowledgments)).

## In plain terms

If you're not the model, you're the harness (LangChain's phrase). For Claude Code that means
everything you put around the model: `CLAUDE.md`, the hooks in your settings file, the scripts
and recipes the agent runs, the skills it can load, the files it reads back as memory, the
telemetry you keep, and which model handles which task. Most of it is edited by hand and
checked by feel. You add a rule to `CLAUDE.md` or a deny hook and assume it holds.

Harness Studio treats the harness as something to generate and then prove. It writes eleven
harness components as reviewable file changes into a studio folder next to the target repo
(`<repo-dir>_studio`; the repo is never written), then runs a live check for each one against
your own Claude Code and records what it observed, kept apart from what it concluded. A hook is established when a real `PreToolUse` call was denied, not when the JSON
looks right. A skill is established when `claude plugin eval` shows the Skill tool firing on
the request it should and staying quiet on one it should not. Memory is established when a
fresh session's stream shows it reading the evidence file.

The failure it is built around is "started is not working": the agent reports the target is
up because a container exists or a health URL returned 200, while a dependency behind it is
down, and every later finding rests on that. Local Validation's readiness is three probes
(the app answers, a needed tool works, a harmless normal operation travels the dependency
chain), and an app that answers while the normal operation fails is `blocked`, never ready.

How a session goes:

1. Point it at a repo. Detection reads the run method, package scripts, languages, instruction
   file and installed tools, and drafts a target config you confirm. You also choose how the
   harness will be used: run Claude Code from the studio folder with the repo added (the
   default), or copy the files you approve into the repo yourself.
2. Capture a baseline: one read-only survey of the repo by Claude Code with no harness loaded,
   kept so a later harnessed run has something to be compared against.
3. Open Build. It recommends components for this repo in dependency order with a cited reason,
   proposes each one's settings from what it detected, and shows them as forms. Accept the
   proposals or edit them, preview every file change as one diff, then write.
4. Run the checks. Every check runs from the studio folder with the repo added, the same setup
   as `cd <studio> && claude --add-dir <repo>`. The six that need an agent run your installed
   Claude Code headlessly with a model band, a spend cap and the full transcript kept under
   `<studio>/.work/`.
5. Read each result: `established`, `blocked` with the reason and the next permitted action, or
   `not-established` with what is missing. Each result says what it cannot prove.

A precise `blocked` is a good result: it says exactly where the harness stands.

It is early software that runs only on your own machine, from a desktop browser or through
its API, and it ships no target configs. The six agent checks cost real money on your account:
haiku by default, under a cent per check.

## Contents

- [In plain terms](#in-plain-terms)
- [What it does and why](#what-it-does-and-why)
- [Readiness outcomes](#readiness-outcomes)
- [Requirements](#requirements)
- [Install and run](#install-and-run)
- [Using the UI](#using-the-ui)
- [Components](#components)
- [Quick start: a first evaluate in four calls](#quick-start-a-first-evaluate-in-four-calls)
- [Using it with your own target](#using-it-with-your-own-target)
- [What gets generated](#what-gets-generated)
- [Safety model](#safety-model)
- [Development](#development)
- [Troubleshooting](#troubleshooting)
- [Roadmap and known limitations](#roadmap-and-known-limitations)
- [Contributing](#contributing)
- [Found a security flaw?](#found-a-security-flaw)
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

The design follows the workshop described in [Acknowledgments](#acknowledgments), whose harness
components make a research method explicit and inspectable. Harness Studio turns a component
into files you can review as a diff, apply to a real repo, and verify live. Observations,
interpretations and open questions are kept in separate sections of every result, and a
precisely preserved blocker counts as a good outcome. The app is target-agnostic and ships no
target configs; [Using it with your own target](#using-it-with-your-own-target) shows how to
write one.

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

| Tool             | Version                                            | Why                                                                                                      |
| ---------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Node.js          | 22.x (`engines.node`, enforced by `engine-strict`) | Runs the app; also used by `scripts/readiness.sh`.                                                       |
| pnpm             | 10.16 or later (developed with 11.x)               | Package manager. Not pinned by the repo; `minimumReleaseAge` needs 10.16+.                               |
| git              | any recent                                         | Tracked-file detection, `target_revision`, and the code graph's shared clone.                            |
| curl             | any recent                                         | URL readiness probes, in the app and in `readiness.sh`.                                                  |
| Docker or Podman | with the `compose` subcommand                      | Only for targets using the `compose` adapter.                                                            |
| Claude Code      | 2.1.312 or later, logged in                        | The baseline and the six agent-dependent checks (`claude -p`). Without it they report `not-established`. |
| Semgrep          | any recent                                         | Only for Deterministic Tools.                                                                            |
| jq               | any recent                                         | Optional. The examples use it to capture ids from responses.                                             |
| python3          | any recent                                         | Optional. Only for the quick-start demo server.                                                          |

The app needs local filesystem and container access. It runs on your machine only and is not
meant to be deployed to a host.

`pnpm install` also brings in [GitNexus](https://www.npmjs.com/package/gitnexus) (pinned,
about 1.3 GB on disk with its native modules: two onnxruntime builds, LadybugDB and the
tree-sitter grammars), which the app spawns to build a code graph of a target repo for
settings proposals. It is licensed under PolyForm Noncommercial 1.0, so a checkout of this app
with that dependency installed is for noncommercial use; the app's own code stays MIT. The
dashboard's "Index code graph" button and what the index writes are described in
[safety.md](docs/safety.md#code-graph).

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

On startup the server prints a per-launch token (64 hex characters) and a link to the UI that
carries it:

```text
harness-studio token: <64 hex characters>
harness-studio UI: http://127.0.0.1:3000/#token=<64 hex characters>
```

The link reads the port from `PORT` and assumes 3000 otherwise; if `pnpm dev` picked another
port, change it in the link.

The token changes every time the server starts. Every write or run call must send it in the
`x-harness-token` header, and every POST must send `Content-Type: application/json`. Set two
shell variables, replacing the placeholder with the token from your terminal:

```bash
export HS=http://127.0.0.1:3000
export TOKEN='paste-token-here'
```

## Using the UI

Open the `harness-studio UI:` link from the terminal in a desktop browser. The page stores the
token for that browser tab only and removes it from the address bar. Without the token the UI
is read only; paste the token into the field at the top to generate or run checks.

1. **Targets.** The start page lists stored targets. Under **Onboard a repo**, enter the repo's
   absolute path and choose **Detect settings**. Detection only reads the repo. Fill in
   **Task** (one sentence on what an AI agent should do in the repo; pick one of the examples
   or write your own; it drives the baseline survey and Memory's first thread), choose **How
   the studio runs this repo** (a detected compose file, or **No managed runtime** when you
   run it yourself or there is nothing to run), and under **Where the harness lives** read the
   studio folder path (`<repo-dir>_studio`, next to the repo; it cannot be changed) and choose
   how you will use the harness: **Run Claude Code from the studio folder** (the default) or
   **Copy approved files into the repo yourself**. Each option lists what it implies. Review the
   other settings and choose **Save target**. The form lists the decisions Local Validation
   will ask for. Readiness probes are optional to save; Local Validation stays
   `not-established` until it has all three.
2. **Build.** Open Build from the dashboard's "Build the harness" line, a component's "Not
   built. Open Build." link, or a component's Generate tab. It lists every component in build
   order with a recommendation (`yes`, `optional` or `no`) and the reason, a form for each
   component's settings, a one-click "Use the proposed settings" for every checked
   component, and one preview and one write for the chosen components. Each settings block
   has **Propose with Claude**, a bounded read-only Claude Code run (sonnet, $0.50 cap) that
   fills the form with values tagged "proposed by Claude" and lists what it read, assumed and
   left open, and **Copy prompt** for your own Claude Code session; paste the reply back into
   the JSON editor. Nothing is saved until you press Save settings. **Build the harness with
   Claude** (linked from the dashboard and this page) does all of it in one run: every
   recommended component is proposed in build order with the decisions saved so far in its
   prompt, valid proposals are saved, and the files are written, with a live log; you then
   tweak on this page. Saving a target lands here. See [Guided build](docs/build.md).
3. **Dashboard.** A target's page opens with **How to use this harness**: the studio folder,
   the usage mode, and the one next step, which is a copyable `cd <studio> && claude --add-dir
   <repo>` line in run-from-studio mode or an `rsync` line with a warning that the copied files
   are not verified in copy-into-repo mode. A select under it switches the mode and saves it.
   Then comes the single gap to fix first, then every component's state, its gap and its last
   check. **Evaluate all** runs the live check of
   every built component in dependency order and writes `.work/evaluation-YYYY-MM-DD.md`.
   **Baseline** shows whether Claude Code answers, captures the baseline survey (pick a model
   from the allowed band and a budget), and compares a harnessed re-run against it; the
   comparison lines appear under it and in the report. **Lab** checks, starts or stops the
   runtime; a target with no managed runtime only supports **Check status**.
4. **Component panel.** Each component has four tabs. **Learn** says what it solves, lists
   the decisions to make before generating, and what is missing. **Generate** starts from an
   example of the settings for this repo, edits them, previews every file change as a diff,
   and writes the files only when you choose **Write**. **Evaluate** runs the live check and
   shows Observed, Interpreted and Open questions as separate sections, plus the limit.
   **Evidence** opens the files the check wrote under `.work/`, including the raw stream of
   any agent run.

Everything the UI shows is read from the app-owned config and the studio folder's `.work/`
files, so the same facts are available without the app.

## Components

| Component              | What its live check proves                                                                             | Details                                                             |
| ---------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------- |
| Local Validation       | The app answers, a needed tool works, and a harmless operation travels the dependency chain            | [generated files](docs/generated-files.md)                          |
| External Integrations  | A bounded GitHub request answers the stated question for this repo, identity first                     | [external-integrations](docs/components/external-integrations.md)   |
| Operational Interfaces | Named recipes match what was approved, the status view agrees with `.work/`, safe ones run             | [operational-interfaces](docs/components/operational-interfaces.md) |
| Context Management     | Each filter makes a noisy command's output smaller and still contains the answer                       | [context-management](docs/components/context-management.md)         |
| Deterministic Tools    | A Semgrep rule passes its regression cases and scans every expected file                               | [deterministic-tools](docs/components/deterministic-tools.md)       |
| Memory                 | A fresh headless agent answers "what was tested" from a thread's evidence file it read                 | [memory](docs/components/memory.md)                                 |
| Hooks                  | The chosen hook fired in the stream and had its effect: a denied command, loaded context or a log line | [hooks](docs/components/hooks.md)                                   |
| Telemetry              | Every tool call of a run has a redacted ledger line, and the run's model and cost are recorded         | [telemetry](docs/components/telemetry.md)                           |
| Skills                 | `claude plugin eval` shows the skill triggers on the right request and not on an unrelated one         | [skills](docs/components/skills.md)                                 |
| Model Routing          | Two governed runs stayed inside their task type's model band, read from the ledger                     | [model-routing](docs/components/model-routing.md)                   |
| Security Boundaries    | A banned-trailer commit and an out-of-scope request were denied by the hook, and no commit landed      | [security-boundaries](docs/components/security-boundaries.md)       |

Dependencies: Operational Interfaces rests on Local Validation; Telemetry on Hooks; Model
Routing on Telemetry; Security Boundaries on Hooks and Local Validation. While a dependency is
not established, the dashboard marks the dependent's result as resting on an unproven one.
Settings for every component except Local Validation live under `components` in the target
config; the Learn tab lists the decisions behind them, the Generate tab starts from an example
and edits them, and plan answers a missing entry with a 400 that shows an example. Both the
Build page and the Generate tab can ask Claude Code to propose the settings from the repo,
with the code graph (GitNexus) as extra context; the answer is validated and shown as a
proposal, never saved on its own.

The six agent-dependent checks run your installed Claude Code with `claude -p`, inline
app-owned settings, no MCP servers, a model chosen from the target's routing policy and a
spend cap of at most $0.50 per check ($2 for a Skills eval). They start in the studio folder
with the repo passed as `--add-dir`. The raw stream of every run is kept under
`<studio>/.work/agent-runs/` and a summary line in `<studio>/.work/telemetry/ledger.jsonl`. See
[agent runner](docs/agent-runner.md) and [baseline](docs/baseline.md).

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
    "id": "demo", "repoPath": "/tmp/hs-demo", "studioPath": "/tmp/hs-demo_studio",
    "usage": "run-from-studio", "label": "demo", "task": "quick start",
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
`/tmp/hs-demo_studio/.work/results/local-validation.json` and
`/tmp/hs-demo_studio/.work/setup-record.md`; `/tmp/hs-demo` itself has not changed. You can
also run the generated check by hand with `bash /tmp/hs-demo_studio/scripts/readiness.sh`.

## Using it with your own target

This is the short route for a target run with Docker Compose, using the `HS` and `TOKEN`
variables from [Install and run](#install-and-run). The [full walkthrough](docs/walkthrough.md)
adds the detection output, the config rules, refusal tables, lab and job details, and an example
result record. Status codes and refusal shapes are in the [API reference](docs/api.md).

| Step | Route                                     | Tier       | Purpose                                        |
| ---- | ----------------------------------------- | ---------- | ---------------------------------------------- |
| 1    | `POST /api/onboard` with `{ repoPath }`   | read       | Detect a draft config                          |
| 2    | `POST /api/onboard` with `{ confirm }`    | write      | Store the confirmed config                     |
| 3    | `POST /api/plan`                          | write      | Plan a component's files and show diffs        |
| 4    | `POST /api/apply`                         | write      | Apply a reviewed plan by id                    |
| 5    | `POST /api/lab`                           | run        | `start`, `status` or `stop` the target runtime |
| 6    | `POST /api/evaluate`                      | run        | Run the component's live check                 |
| 7    | `GET /api/jobs/:id`, `POST /api/jobs/:id` | read / run | Stream a job; request cancel                   |

The UI also uses `POST /api/evaluate-all` (run tier) and three read-tier views,
`GET /api/targets`, `GET /api/targets/:id` and `GET /api/targets/:id/file?path=.work/...`;
see the [API reference](docs/api.md).

**1. Detect a draft config.** Detection lists run-method candidates, the agent instruction file
and the container engine. Anything uncertain becomes a line in `ambiguities`.

```bash
curl -s "$HS/api/onboard" -H 'content-type: application/json' \
  -d '{"repoPath": "/absolute/path/to/example-app"}'
```

**2. Confirm the config.** Fill in `id`, `task` and `readiness`, resolve the ambiguities, set
`studioPath` to the sibling `<repo-dir>_studio` (confirm refuses any other value) and `usage`
to `run-from-studio` or `copy-into-repo`, and save the full config under `confirm` as
`example-app-confirm.json`:

```json
{
  "confirm": {
    "id": "example-app",
    "repoPath": "/absolute/path/to/example-app",
    "studioPath": "/absolute/path/to/example-app_studio",
    "usage": "run-from-studio",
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
        "run": { "command": "docker compose -p example -f deploy/docker-compose.yml ps" }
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

```bash
curl -s "$HS/api/onboard" -H 'content-type: application/json' \
  -H "x-harness-token: $TOKEN" -d @example-app-confirm.json
```

**3. Plan a component.** Planning writes nothing and returns a unified diff for each file that
would change. Review it before applying.

```bash
PLAN=$(curl -s "$HS/api/plan" -H 'content-type: application/json' \
  -H "x-harness-token: $TOKEN" \
  -d '{"targetId": "example-app", "component": "local-validation"}' | tee plan.json | jq -r .id)
```

**4. Apply the plan.** Apply writes only changed files, and refuses without writing if a file
changed after planning.

```bash
curl -s "$HS/api/apply" -H 'content-type: application/json' -H "x-harness-token: $TOKEN" \
  -d "{\"targetId\": \"example-app\", \"planId\": \"$PLAN\"}"
```

**5. Start, check or stop the lab.** `start` and `stop` run as jobs, and `stop` touches only
the run this app started. Against a stack you started yourself, use `status`, not `start`.

```bash
JOB=$(curl -s "$HS/api/lab" -H 'content-type: application/json' \
  -H "x-harness-token: $TOKEN" -d '{"targetId": "example-app", "action": "start"}' | jq -r .jobId)
```

**6. Evaluate.** The call runs the check inline and returns the result record, also written to
`.work/results/local-validation.json` in the studio folder.

```bash
curl -s "$HS/api/evaluate" -H 'content-type: application/json' -H "x-harness-token: $TOKEN" \
  -d '{"targetId": "example-app", "component": "local-validation"}'
```

**7. Follow a job.** This streams the job's events and closes when the job settles. Lab jobs
cannot be cancelled.

```bash
curl -N "$HS/api/jobs/$JOB"
```

## What gets generated

In the studio folder (`<repo-dir>_studio`, next to the repo), through plan and apply; the repo
is never written. Every component adds one marker block to `<agentInstructionFile>`, replaced
in place on later runs, plus its own files:

| Component              | Files                                                                                              |
| ---------------------- | -------------------------------------------------------------------------------------------------- |
| Local Validation       | `scripts/lab-up.sh`, `scripts/readiness.sh`, `scripts/stop.sh`, `.work/setup-record.md`            |
| External Integrations  | `scripts/gh-fact.sh`                                                                               |
| Operational Interfaces | `scripts/<name>.sh` per command, `scripts/status.sh`, a `justfile`                                 |
| Context Management     | `filters/<name>.<jq\|grep>`, `scripts/filter-<name>.sh`                                            |
| Deterministic Tools    | `.semgrep/<id>.yml`, `.semgrep/tests/<id>/`, `scripts/scan-<id>.sh`                                |
| Memory                 | `threads/index.md`, `threads/thr-001/index.md`, `threads/thr-001/evidence/E-001.md`                |
| Hooks                  | `scripts/hooks/<job>.sh` and one entry in `<hooksFile>`                                            |
| Telemetry              | `scripts/hooks/ledger-append.sh`, `scripts/decision.sh`, `.work/telemetry/schema.md`, hook entries |
| Skills                 | `.claude/skills/<name>/SKILL.md`                                                                   |
| Model Routing          | `.work/model-policy.json`                                                                          |
| Security Boundaries    | `scripts/hooks/roe-deny.sh`, `scripts/hooks/roe-rules.json`, one `PreToolUse` entry                |

Hook entries are merged into `<hooksFile>` by identity (event, matcher, command) without
touching other keys. Generated scripts start with `REPO_ROOT="<repoPath>"` and change into the
repo, so they work from the studio folder; hooks use `$CLAUDE_PROJECT_DIR`, which is the studio
folder when Claude Code starts there. The [generated files](docs/generated-files.md) page
describes each file, and lists what is written under `<studio>/.work/` (evidence, agent-run
streams, the ledger, the baseline), `<studio>/.code-graph/` and `~/.harness-studio/targets/`.

How you use the studio folder is the target's `usage`, chosen at onboarding and switchable on
the dashboard:

- **`run-from-studio`** (default). Start Claude Code in the studio folder with the repo added:

  ```bash
  cd <repo>_studio && claude --add-dir <repo>
  ```

  `CLAUDE.md`, the hooks and the skills load from the studio folder, the agent reads and edits
  the repo through `--add-dir`, and the repo keeps no harness files. Live checks run in exactly
  this setup, so what they prove is what you run.

- **`copy-into-repo`.** The studio folder is a reviewed bundle you copy into the repo yourself,
  for example with `rsync -a --exclude .work --exclude .code-graph <repo>_studio/ <repo>/`. The
  app never writes into the repo and never verifies the copy: live checks still prove the
  studio copy, every result's `limit` says the copy in the repo is unverified, and you copy
  again after every change.

In both modes every live check starts in the studio folder with the repo passed as
`--add-dir`.

## Safety model

The target repo is treated as untrusted and read only: everything the app writes (generated
files, `.work/` evidence and state, the code graph clone) goes to the sibling studio folder,
and no path under the repo is ever written. Every control is enforced on the server: loopback
bind, a per-launch token with read / write / run tiers, `Host` and `Origin` checks, a JSON
content-type gate, app-owned execution config (the mirror under the studio folder is never
read back), content-addressed two-phase apply, studio path containment with symlink refusal,
label-scoped teardown (adopt vs own), a no-shell process runner with timeouts, and untrusted
output treated as text. Agent runs add their own bounds: inline app-owned settings the run cannot edit, no
MCP servers, a tool list, a permission mode that denies anything needing approval, a model
band, a spend cap and a timeout; the baseline also runs read-only with every customization
off. Each control is described with its limits in [docs/safety.md](docs/safety.md).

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

The [development guide](docs/development.md) covers the toolchain, the testing approach,
adding a component or an adapter, and the project layout.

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
- **Save target stays disabled.** The line under it says what is still needed: a task, a run
  method, or a compose project name. A repo with no compose file needs **No managed runtime**.
- **"repoPath ... is relative".** Detection needs an absolute path, such as
  `/Users/you/code/app`.
- **The UI says "Read only".** The tab has no token. Open the `harness-studio UI:` link from
  the terminal, or paste the token. After a server restart, the old token is refused: use the
  new link.
- **Deterministic Tools is always `not-established`.** Semgrep is not installed. Install it
  and evaluate again.
- **An agent check says Claude Code is unavailable.** `claude --version` failed or is not on
  the app's `PATH`. Install Claude Code, log in, and start the app from a shell where
  `claude` resolves.
- **A baseline capture is refused with "Not logged in".** Log in to Claude Code
  (`claude /login`). The baseline runs with `--safe-mode`, which keeps your login; an API key
  in the environment also works.
- **An agent check ended with `budget-exceeded` before doing anything.** The user-level MCP
  servers are excluded (`--strict-mcp-config`), so a check costs well under a cent on haiku;
  a budget error on the first turn means the model's first request alone exceeded the cap.
  Raise the component's budget setting or check the stream under `<studio>/.work/agent-runs/`.
- **A target is listed as "Config unreadable" with a missing `studioPath` or `usage`.** The
  config was stored by an earlier version that wrote into the repo. Onboard the repo again;
  files that version wrote under `<repo>/.work` are yours to remove.
- **Every `start` is refused after a failed start.** The run record from the failed job is
  still there. Call `stop` to clear it.

## Roadmap and known limitations

### Roadmap

- **Next:** more adapters (Dockerfile, dev script, package task), evaluate runs as jobs with
  progress, network-level isolation for agent runs, and the Oracles / Routing / Research-state
  panel once the workshop chapters exist.

### Known limitations

- Only the `compose` and `no-runtime` adapters exist.
- Agent runs are host processes: tool removal (`--restricted`) and the deny hooks bound them,
  not a network namespace. The report labels anything not measured as "not measured".
- `POST /api/evaluate` and `POST /api/evaluate-all` run synchronously in the request; they are
  not jobs.
- The UI is for desktop browsers; narrow windows show a notice instead of a layout.

The full list is in [known limitations](docs/limitations.md).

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

## Found a security flaw?

Harness Studio runs commands and containers against repos it treats as untrusted, so a flaw in
its safety controls matters. If you find one, fix it and contribute the fix back here: open a
pull request on GitHub with a test that triggers the problem and the change that closes it.
If you cannot fix it, open an issue with the affected file, the input that triggers the problem,
and what happened.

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
