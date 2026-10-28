# Harness Studio generated files

Part of the [Harness Studio](../README.md) documentation.

## In the target repo (through plan and apply)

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
are adopted, not owned (see [label-scoped teardown](safety.md)).

The four newer components document their own files:
[External Integrations](components/external-integrations.md),
[Operational Interfaces](components/operational-interfaces.md),
[Context Management](components/context-management.md) and
[Deterministic Tools](components/deterministic-tools.md).

## Under `<repo>/.work/` (evidence and state, excluded from git)

| Path                                 | Written by                                                                          |
| ------------------------------------ | ----------------------------------------------------------------------------------- |
| `.work/harness-studio.json`          | Confirm: a human-readable mirror of the config. Never read back to drive execution. |
| `.work/setup-record.md`              | Apply creates it if absent; evaluate overwrites it with the labeled evidence.       |
| `.work/results/<component>.json`     | Evaluate: the result record.                                                        |
| `.work/evidence/<component>.md`      | Evaluate: the labeled evidence for every component except Local Validation.         |
| `.work/evaluation-YYYY-MM-DD.md`     | Evaluate all: the state table, tuple, top gap and baseline line.                    |
| `.work/jobs/<id>.json`               | Job runner: job state, rewritten after each event.                                  |
| `.work/compose-override.<runId>.yml` | Lab start: the override that adds the run label to every service.                   |

The setup record has the sections Observed, Interpreted, Open questions and Limit, plus
`target_revision`.

## Under `~/.harness-studio/targets/` (app-owned)

| Path                | Content                                                               |
| ------------------- | --------------------------------------------------------------------- |
| `<id>.json`         | The authoritative target config. This is the only copy the app reads. |
| `<id>.lab-run.json` | The lab run this app started: `{ runId, startedAt, jobId }`.          |
| `<id>.results.json` | SHA-256 of each result file the app wrote, keyed by component.        |

Only a recorded run is ever stopped.
