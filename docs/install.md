# Install and run

Part of the [Harness Studio](../README.md) documentation. This page has the requirements, the
install policy, how the server is started and reached, and what to do when something refuses.

## Requirements

| Tool             | Version                                            | Why                                                                                                      |
| ---------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Node.js          | 22.x (`engines.node`, enforced by `engine-strict`) | Runs the app; also used by `scripts/readiness.sh`.                                                       |
| pnpm             | 10.16 or later (developed with 11.x)               | Package manager. Not pinned by the repo; `minimumReleaseAge` needs 10.16+.                               |
| git              | any recent                                         | Tracked-file detection, `target_revision`, and the shared clone the code graph is built from.            |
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
settings proposals. The graph is built in a shared git clone under the studio folder
(`<repo>_studio/.code-graph/src`), never in the repo itself. It is licensed under PolyForm
Noncommercial 1.0, so a checkout of this app with that dependency installed is for
noncommercial use; the app's own code stays MIT. The dashboard's "Index code graph" button and
what the index writes are described in [safety.md](safety.md#code-graph).

## Install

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

## Run and reach the server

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
`x-harness-token` header, and every POST must send `Content-Type: application/json`. For the
API examples in these docs, set two shell variables, replacing the placeholder with the token
from your terminal:

```bash
export HS=http://127.0.0.1:3000
export TOKEN='paste-token-here'
```

The UI is described in [Using the UI](ui.md); the API in the [quick start](quick-start.md),
the [walkthrough](walkthrough.md) and the [API reference](api.md).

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
- **Every `start` is refused after a failed start.** The run record from the failed job is
  still there. Call `stop` to clear it.
