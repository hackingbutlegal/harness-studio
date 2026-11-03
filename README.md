# Harness Studio

Harness Studio generates the files that make Claude Code safe and useful on a repo, writes them
into a folder beside the repo, and then proves each one by running Claude Code against it. A
hook counts as working when a real command was denied, not when the JSON looks right.

**Status:** pre-release, local-only. **Author:** Jackie Singh, Web3 Studios LLC.
**License:** [MIT](LICENSE). Based on the _Harness Engineering for Vulnerability Research_
workshop by Graham Helton and Ryan Basden (see [Acknowledgments](#acknowledgments)).

## New to harness engineering? Five terms

- **Harness.** Everything around the model: `CLAUDE.md`, hooks, scripts, skills, memory files,
  telemetry, and which model handles which task. If you are not the model, you are the harness.
- **Component.** One part of a harness that solves one problem, such as "deny dangerous
  commands" or "remember what was tested". Harness Studio has eleven.
- **Studio folder.** `<repo>_studio`, next to the repo (`<repo>_studio_2` and up when that
  folder already exists). Every generated file goes there. The repo itself is only read, never
  written.
- **Live check.** A short, bounded run of your own Claude Code that tries to use the component
  and records what happened. Under a cent on haiku.
- **Result.** `established` (observed working), `blocked` (a named obstacle, with the next
  step), or `not-established` (could not observe). Every result says what it cannot prove, and a
  precise `blocked` is a good result.

## How a session goes

1. **Point it at a repo.** Detection reads how the repo runs and drafts a config you confirm.
2. **Capture a baseline.** One read-only survey of the repo by Claude Code with no harness, so a
   later harnessed run has something to compare against.
3. **Build.** The Build page recommends components for this repo, proposes their settings, and
   shows every file change as one diff before writing. Claude Code can propose the settings
   from the repo, one component at a time or all at once.
4. **Check.** Each component's live check runs and its result lands on the dashboard.
5. **Use the harness.** Start Claude Code from the studio folder with the repo added, or copy
   the files you approve into the repo.

## Try it

Node 22, pnpm and a logged-in Claude Code are needed; see [Install and run](docs/install.md)
for the full list and for troubleshooting.

```bash
git clone https://github.com/hackingbutlegal/harness-studio.git
cd harness-studio
pnpm install
pnpm dev
```

Open the `harness-studio UI:` link the terminal prints, enter a repo path under **Onboard a
repo**, and follow the page. [Using the UI](docs/ui.md) describes each screen. To drive it from
the command line instead, the [quick start](docs/quick-start.md) reaches a first result in four
API calls against a scratch repo.

## The eleven components

| Component                                                           | What its live check proves                                                                     |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| [Local Validation](docs/components/local-validation.md)             | The app answers, a needed tool works, and a harmless operation travels the dependency chain    |
| [External Integrations](docs/components/external-integrations.md)   | A bounded GitHub request answers the stated question for this repo                             |
| [Operational Interfaces](docs/components/operational-interfaces.md) | Named recipes match what was approved and the safe ones run                                    |
| [Context Management](docs/components/context-management.md)         | Each filter makes a noisy command's output smaller and still contains the answer               |
| [Deterministic Tools](docs/components/deterministic-tools.md)       | A Semgrep rule passes its regression cases and scans every expected file                       |
| [Memory](docs/components/memory.md)                                 | A fresh agent answers "what was tested" from an evidence file it read                          |
| [Hooks](docs/components/hooks.md)                                   | The hook fired and had its effect: a denied command, loaded context, a log line or a held stop |
| [Telemetry](docs/components/telemetry.md)                           | Every tool call of a run has a redacted ledger line with the run's model and cost              |
| [Skills](docs/components/skills.md)                                 | `claude plugin eval` shows the skill triggers on the right request and not on an unrelated one |
| [Model Routing](docs/components/model-routing.md)                   | Two governed runs stayed inside their task type's model band                                   |
| [Security Boundaries](docs/components/security-boundaries.md)       | A banned-trailer commit and an out-of-scope request were denied, and no commit landed          |

Six checks run your installed Claude Code headlessly with app-owned settings, no MCP servers, a
model from the target's routing policy and a spend cap. The full transcript of every run is
kept under `<repo>_studio/.work/`.

## Why live checks

A harness scorer can tell you that `CLAUDE.md` has a "Definition of Done" heading and that
`init.sh` starts with `set -e`; it cannot tell you whether the agent obeys either. Harness
Studio asks the running agent to do the thing and records what happened, keeping what it
observed, what it concluded and what stays open in separate lists. Structure is cheap to fake
and cheap to check; behavior is what the harness is for.

## Safety

The repo is treated as untrusted and is only read. The server listens on loopback with a
per-launch token, writes only into the studio folder, runs no shell, and bounds every agent run
with inline settings, a tool list, a model band, a spend cap and a timeout. Each control and its
limits are in the [safety model](docs/safety.md).

## Documentation

- [Install and run](docs/install.md), [Using the UI](docs/ui.md),
  [quick start](docs/quick-start.md), [walkthrough](docs/walkthrough.md) for a compose target
- [Guided build](docs/build.md), [preserved baseline](docs/baseline.md),
  [agent runner](docs/agent-runner.md)
- [Generated files](docs/generated-files.md), [API reference](docs/api.md),
  [safety model](docs/safety.md), [known limitations and roadmap](docs/limitations.md)
- [Development](docs/development.md): toolchain, tests, adding a component, contributing

## Contributing

Work on a branch, run the gates, open a pull request that says what the diff does. The steps
and the gates are in [development](docs/development.md#contributing). If you find a flaw in the
safety controls, open a pull request with a test that triggers it and the change that closes
it, or an issue with the file, the input and what happened.

## License

[MIT](LICENSE). Copyright (c) 2026 Jackie Singh. Contributions are accepted under the same
license. The workshop book this project is based on is a separate work by its authors and is
not covered by this license.

## Acknowledgments

**Graham Helton and Ryan Basden**, for the workshop _Harness Engineering for Vulnerability
Research_, delivered at the [[un]prompted conference](https://unpromptedcon.org) in October 2026,
and its [companion book](https://github.com/grahamhelton/harness-engineering-workshop-book).
The harness components, the three-probe readiness check, the observed / interpreted /
open-questions record format, and the "a preserved blocker is a good outcome" stance come from
their work. Harness Studio is an independent implementation of that method and is not affiliated
with the authors or the conference.
