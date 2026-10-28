# Model Routing

Part of the [Harness Studio](../../README.md) documentation.

A research task rarely needs the most capable model, and a hard one is wasted on the cheapest.
Left alone, an agent picks whatever it was started with. This component writes down a band for
each kind of task, the cheapest acceptable model (the floor) and the most capable allowed (the
ceiling), tells the researcher to start at the floor, and proves with two governed runs that the
studio's own pick stays inside the band. It depends on Telemetry, whose ledger is where the
proof is read.

## Where the band is enforced

The band is enforced where the harness chooses a model: the studio's own runs, a subagent's
`model` frontmatter, and `--model` on a single run. Inside one interactive Claude Code session
it is advisory. Nothing in this component stops a researcher from switching models there, so the
instruction file asks them to follow the band and say why when they move up.

## Config

Stored in the app-owned target config under `components["model-routing"]`. Plan refuses with a
400 and an example when the entry is absent. Unknown keys are rejected.

| Field                        | Required | Default                                                                          | Meaning                                                                                           |
| ---------------------------- | -------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `default`                    | yes      |                                                                                  | Band (`floor`, `ceiling`) for a task type no route names.                                         |
| `tasks[].type`               | yes      |                                                                                  | Lowercase slug the app looks the band up by. Unique.                                              |
| `tasks[].description`        | yes      |                                                                                  | What the task is.                                                                                 |
| `tasks[].patterns`           | yes      |                                                                                  | Words a researcher would use for it. Advisory only.                                               |
| `tasks[].floor` / `ceiling`  | yes      |                                                                                  | One of `haiku`, `sonnet`, `opus`, `fable`, cheapest first. The floor must not exceed the ceiling. |
| `probes.cheap` / `expensive` | no       | `harness-check` and `exploit-reasoning`, prompt "Reply with the single word ok." | The task type and one-turn prompt of each live-check run.                                         |

The app adds its own task types, `harness-check` (haiku..haiku), `baseline-survey`
(haiku..opus) and `settings-proposal` (sonnet..opus), when the config omits them, so its own
runs always have a band.

```json
{
  "components": {
    "model-routing": {
      "default": { "floor": "haiku", "ceiling": "sonnet" },
      "tasks": [
        {
          "type": "file-search",
          "description": "File search, log triage and inventory questions",
          "patterns": ["find", "grep", "list", "where is", "triage"],
          "floor": "haiku",
          "ceiling": "sonnet"
        },
        {
          "type": "exploit-reasoning",
          "description": "Reasoning about reachability, control and impact of a candidate flaw",
          "patterns": ["exploit", "reachability", "impact", "proof of concept"],
          "floor": "sonnet",
          "ceiling": "opus"
        }
      ]
    }
  }
}
```

### Proposing settings with Claude

The proposal prompt has Claude Code read CLAUDE.md or AGENTS.md, `docs/`, the README and the
target task first, then propose this block. The answer is capped: at most 5 tasks, each with a
type of 24 characters, a description of 60 and at most 4 patterns of 20; probe types at most 24
and prompts at most 60.

## Generated files

| Path                      | Content                                                               |
| ------------------------- | --------------------------------------------------------------------- |
| `<agentInstructionFile>`  | A marker block `<!-- harness-studio:model-routing -->` (see below).   |
| `.work/model-policy.json` | A mirror of the policy: `_note`, `default` and `tasks`. No timestamp. |

The mirror lists every task type with its description, patterns, floor and ceiling, including
the app task types added above. `_note` says it mirrors the app-owned policy and that the app
enforces its own copy: editing the file changes nothing about enforcement, and the live check
reports an edit as `failed`.

The marker block holds a table of task types with floor, ceiling and patterns, then the seam
statement above, then three rules: start every task at its floor; move up only when the floor's
output is insufficient, and say why (a Decision line with `scripts/decision.sh` when Telemetry is
built); never go above the ceiling.

No subagents are generated.

## Live check

Evaluate first compares `.work/model-policy.json` with what plan generates now. Then it makes
two governed runs through `ctx.agent.run`, each started in the studio folder with the repo
added, with no tools, `dontAsk` permissions and a
`$0.10` budget: `model-routing-cheap` under `probes.cheap.type` and `model-routing-expensive`
under `probes.expensive.type`. Each run's model is the policy's pick for its task type, the
floor. Then it reads `.work/telemetry/ledger.jsonl`, finds the `RunSummary` line whose `run_id`
equals each run, and maps each recorded canonical id to an alias (`claude-haiku-*` to haiku,
`claude-sonnet-*` to sonnet, `claude-opus-*` to opus, `claude-fable-*` to fable) to compare it
with the band.

| State             | Condition                                                                                                                                                                                                                                                                                                                                                                         |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `established`     | Both ledger records name only models inside their bands, and the cheap probe's most capable model ranks no higher than the expensive probe's. When they are equal (overlapping bands) the record says so: conformance is shown, separation is not.                                                                                                                                |
| `failed`          | A recorded model is outside its band (the record quotes the model and the band), the policy mirror differs from the plan, or the host refused its own pick with a policy refusal, which means the policy is inconsistent.                                                                                                                                                         |
| `not-established` | Not built or no config entry; Claude Code unavailable; a run ended in anything but success (budget, timeout); a `RunSummary` line is missing (Telemetry's ledger is the evidence, so the gap names that dependency); a recorded id maps to no alias, which is named; the cheap probe used a more capable model than the expensive one; or the evidence file could not be written. |

Evidence goes to `.work/model-routing/check.json`: for each run the request (task type, band,
picked model), the run id, outcome, cost, the full ledger record and the path of the raw stream
under `.work/agent-runs/`. The result lists the check file and both stream paths.

## Limits

- Two one-turn runs show which models the ledger recorded for two task types at that time. They
  do not show what an interactive session, a subagent or any other run used.
- The ledger line is written by the studio's runner from the model ids the stream reported. A
  model that the stream does not report cannot be compared, and is `not-established`.
- If the two probe types share a model the check still passes; it then proves conformance with
  the band, not that cheap and expensive tasks are told apart.
- Bands are cost ordering only (`haiku`, `sonnet`, `opus`, `fable`). They say nothing about
  whether the floor model is good enough for the task, which only the researcher can judge.
