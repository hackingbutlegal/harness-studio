# Preserved baseline

Part of the [Harness Studio](../README.md) documentation.

A harness is only worth keeping if it changes what an agent does on the target, and a change
can only be seen against a record of what the agent did without it. The baseline is that
record: one broad survey of the repo with no harness loaded, preserved under
`.work/baseline/` with the revision, the prompt, the answer and every tool call. The
evaluation report compares against it wherever it makes a claim and labels the rest "not
measured".

## Capture

`POST /api/baseline` with `{ targetId, action: "capture", model?, maxBudgetUsd? }` (run
tier) starts a `baseline-capture` job. It is refused, with nothing run, when Claude Code is
unavailable, when the model is outside the `baseline-survey` band of the target's model
policy, when the budget is over $5, or while another baseline job for the target is running.

| Setting | Value                                                                                                                                                                                                                      |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Model   | The request's, else the floor of the `baseline-survey` band (haiku)                                                                                                                                                        |
| Budget  | The request's, else $0.50; at most $5                                                                                                                                                                                      |
| Tools   | `Read`, `Glob`, `Grep`, with permission mode `dontAsk`                                                                                                                                                                     |
| Flags   | `--safe-mode` (no settings hooks, skills or plugins; normal auth) and `--restricted` (no commands, no network, files confined to the repo)                                                                                 |
| Prompt  | A survey for the target's task: what the repo is, how it runs, its input-handling boundaries, what to test first and why, what files alone cannot answer, with observations, interpretations and open questions kept apart |
| Answer  | Structured output with those eight fields, strings or lists of strings, capped (240 characters per text, 4 items of 120 per list) so the whole answer stays under the CLI's 4 KiB cut on structured output                 |

**Why safe mode and restricted.** The baseline runs before Security Boundaries or Model
Routing may exist, so it carries its own limits: read-only tools, no commands, no network, a
budget and a time limit. `--safe-mode` keeps any harness already in the repo out of the run,
so the record is of the agent without it. The design spec names `--bare` for this; `--bare`
refuses an OAuth login, so the runner uses `--safe-mode` (see [agent-runner](agent-runner.md)).

Before the run the job snapshots the harness inventory, from files only: whether the
instruction file exists and which `harness-studio:*` marker blocks it holds, whether the
hooks file exists and which hook events it configures, `scripts/readiness.sh`,
`threads/index.md`, the line count of `.work/telemetry/ledger.jsonl`, the entries of
`.claude/skills/`, and `components_built`: every registered component whose `missing()`
check is empty.

Files written:

| File                              | Content                                                                                                                   |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `.work/baseline/baseline.json`    | The record: revision, model, budget, cost, turns, tool calls, outcome, `complete`, inventory, prompt, answer, stream path |
| `.work/baseline/prompt.md`        | The prompt as sent                                                                                                        |
| `.work/baseline/response.md`      | The answer as one section per field                                                                                       |
| `.work/baseline/tool-calls.jsonl` | One line per tool call: id, name, input                                                                                   |
| `.work/agent-runs/<run>.jsonl`    | The raw stream, kept by the agent runner                                                                                  |

A run that does not succeed (budget exceeded, timeout, cancelled, error) is still
preserved, as a record of what happened, with `complete: false`. A new capture replaces the
previous baseline.

The SHA-256 of `baseline.json` is stored in the app store. The dashboard and the report read
the file back only when its hash matches, so a baseline planted or edited in the target repo
is shown as untrusted and never compared against.

## Compare

`{ targetId, action: "compare" }` starts a `baseline-compare` job: the controlled change. It
re-runs the baseline's prompt with the same model, tools and budget, still `--restricted`,
but not in safe mode, and with the `hooks` key of the repo's hooks file as settings when that file
parses and validates. Other keys of that file are not passed: they are not part of the harness
under comparison, and some (an API key helper, a status line) run commands. Compare is
refused without a verified baseline, against an incomplete one, or with a model or budget in
the body.

The job writes `.work/baseline/comparison-<timestamp>.json` and stores its hash: both runs'
tool calls, cost and turns, the hooks the harnessed run reported, whether it read
`threads/index.md` or any `scripts/` file, and per survey field the item count of each answer
and whether the items are identical. The view shows the newest comparison whose hash
matches and that was made against the current baseline.

## What the report can claim

The baseline section of `.work/evaluation-YYYY-MM-DD.md` and of the dashboard states:

- when the baseline was captured, at which revision, whether that revision is the current
  one, with which model, how many tool calls and what cost;
- per component whose build state differs from the baseline, or that is built and not
  established, its build state at baseline and its state now; the rest are counted in one
  line ("N components unchanged since the baseline");
- when a comparison exists, the harnessed run's tool calls and cost against the baseline's,
  how many hooks fired, whether it read `threads/index.md` or `scripts/`, and which survey
  fields differ, or that the fields were not compared when the harnessed run gave no
  structured answer.

It states differences, never improvement. Whether the harnessed answer is more correct or
more useful is a judgment the report cannot make; it says so with "not measured". One
re-run is one sample: a different count of tool calls or items can be noise in a
non-deterministic agent, not an effect of the harness.
