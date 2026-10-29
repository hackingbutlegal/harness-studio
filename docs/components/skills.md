# Skills

Part of the [Harness Studio](../../README.md) documentation.

A skill is a folder with a `SKILL.md` that gives the agent a method for a recurring task. It
makes the method more consistent, not deterministic: the model still interprets the steps. It
also adds no capability. Tools do the work; the skill says what to gather and how to report.
This component generates one skill, by default the handoff bundle that packages a suspected
finding for independent manual review, and checks behaviorally that the agent loads it on the
right request and not on an unrelated one.

## Config

Stored in the app-owned target config under `components["skills"]`. Plan refuses with a 400
and an example when the entry is absent. Unknown keys are rejected.

| Field              | Required | Default               | Meaning                                                                                               |
| ------------------ | -------- | --------------------- | ----------------------------------------------------------------------------------------------------- |
| `name`             | no       | `handoff-bundle`      | Skill directory and frontmatter `name`: 1-64 lowercase letters, digits or hyphens, none at the ends.  |
| `description`      | no       | the generated default | Frontmatter `description`, one line, at most 1024 characters: what the skill does and when to use it. |
| `shouldTrigger`    | yes      |                       | A request the skill must trigger on; the should-trigger eval case.                                    |
| `shouldNotTrigger` | yes      |                       | An unrelated request it must not trigger on; the should-not-trigger eval case.                        |
| `maxCostUsd`       | no       | `2`                   | Hard spend ceiling for the eval run.                                                                  |
| `runs`             | no       | `1`                   | Agent runs per case (1-5).                                                                            |

```json
{
  "components": {
    "skills": {
      "name": "handoff-bundle",
      "shouldTrigger": "I think the viewer role can delete other users' reports. Package what we have so a reviewer can verify it without me.",
      "shouldNotTrigger": "Explain what a docker compose profile is.",
      "maxCostUsd": 2,
      "runs": 1
    }
  }
}
```

Name and description are validated against the Agent Skills spec when planning, not only when
the config is read. A name or description that breaks it is refused with the field, the
problem and the fix. The description is written to the frontmatter as a JSON string, which is
valid YAML, so a colon or a quote in it cannot break the frontmatter.

### Proposing settings with Claude

The proposal prompt has Claude Code read `.claude/skills`, `.claude/commands`, any runbooks,
CONTRIBUTING and CLAUDE.md first, then propose this block. The answer is capped: the name at
most 64 characters, the description at most 300, `shouldTrigger` at most 160, `shouldNotTrigger`
at most 120.

## Generated files

| Path                             | Content                                                       |
| -------------------------------- | ------------------------------------------------------------- |
| `<agentInstructionFile>`         | A marker block `<!-- harness-studio:skills -->` (see below).  |
| `.claude/skills/<name>/SKILL.md` | The skill: spec frontmatter and the handoff-bundle procedure. |

The marker block names the skill, says when it triggers (its description), what it produces
(`.work/handoff/<slug>/handoff.md`, copies of the cited evidence and
`.work/handoff/<slug>.tar.gz`; files only, nothing sent), that it is a procedure and not a
capability, and what the live check proves and does not.

The default description is the trigger: "Use when a suspected finding, such as a possible
vulnerability or defect, needs to be packaged for independent manual review." The body is the
book's procedure:

1. Gather the tested versions and `target_revision`, source paths and callers, the hypothesis
   and test conditions, evidence for and against with the path of each record, assumptions,
   unresolved questions and any supplied agreements. Keep observed facts, inferences and
   unanswered questions apart. Do not invent affected versions or agreements.
2. Rate readiness: high (mechanism and callers, reproduction with a control, reachability and
   impact established), medium (solid reproduction, one stated nonmaterial inference) or
   blocked (a missing answer could change the claim; write the question and next step).
3. Write `.work/handoff/<slug>/handoff.md` with a fixed section order, copy every cited record
   into `.work/handoff/<slug>/evidence/` after reviewing it for secrets, then run
   `tar -czf .work/handoff/<slug>.tar.gz -C .work/handoff <slug>` and list the archive.
4. Report the archive path, readiness and open questions, and state plainly that nothing was
   sent or published and that a human judges and sends.

## Live check

Evaluate is behavioral. It first checks the config, that every generated file exists, and that
each equals what plan generates now (a file that differs is never wrapped or run). It then
asks `ctx.agent.availability()`. With all of that in order it scaffolds a throwaway plugin
under the studio folder's `.work/skills-eval/plugin/` and runs `claude plugin eval` over it
through the process runner, from that folder (10 minute timeout):

```text
.work/skills-eval/plugin/
  .claude-plugin/plugin.json                       {"name": "harness-studio-skills-eval", ...}
  skills/<name>/SKILL.md                           exact copy of the generated file
  evals/should-trigger/prompt.md
  evals/should-trigger/graders/skill-used.md
  evals/should-not-trigger/prompt.md
  evals/should-not-trigger/graders/skill-unused.md
```

```bash
claude plugin eval <studio>/.work/skills-eval/plugin \
  --json <studio>/.work/skills-eval/result.json --trust-plugin --no-publish \
  --runs <runs> --max-cost-usd <maxCostUsd> --ablation none \
  --model <model for the harness-check task type>
```

### Case and grader format

This is the format `claude plugin eval` reads on Claude Code 2.1.312, learned from
`claude plugin eval init --bare` and the plugin evals docs
(https://code.claude.com/docs/en/plugin-evals.md). A case is a directory under `evals/`
holding `prompt.md` and `graders/*.md`.

`evals/should-trigger/prompt.md` (`Skill` must be in `allowed_tools` for a case to use a
skill; an unknown frontmatter key is an error):

```markdown
---
max_turns: 3
allowed_tools: [Skill]
---

<settings.shouldTrigger>
```

`evals/should-trigger/graders/skill-used.md`. `input_match` is a regex over the JSON-encoded
tool input, so it matches `"skill":"<name>"` and the namespaced `plugin:<name>` form:

```markdown
---
type: tool_used
tool: Skill
input_match: '"skill"\s*:\s*"(?:[\w-]+:)?handoff-bundle"'
---
```

`evals/should-not-trigger/graders/skill-unused.md`. "Did not trigger" is `min: 0, max: 0`:

```markdown
---
type: tool_used
tool: Skill
min: 0
max: 0
---
```

### Why `--ablation none`

The spec proposed `--ablation with-without` for a baseline arm. The help text for the option
says:

> Run a no-plugin baseline arm and report the score delta (none | with-without; default:
> with-without whenever a plugin resolves — by name, or from the target path — and none when
> nothing does; under with-without, graders marked with-only, incl. `tool_used: Skill`, are a
> plugin-fired indicator rather than part of the score)

Under `with-without` the Skill grader would no longer be the score, so the score could not say
whether the skill fired. The studio uses `none` and asks the question directly. A baseline arm
for this component remains an open question (see Limits).

### Result document

The `--json` file is a versioned document (`schemaVersion: 1`). The studio reads only these
fields and ignores the rest. This is a real run, trimmed (the fixture is
`src/lib/components/skills/__fixtures__/eval-pass.json`):

```json
{
  "schemaVersion": 1,
  "claudeVersion": "2.1.312",
  "costUsd": 0.004973,
  "partial": false,
  "cases": [
    {
      "name": "should-not-trigger",
      "arms": {
        "with": [
          {
            "score": 1,
            "passed": true,
            "costUsd": 0.0026861,
            "error": null,
            "graders": [
              {
                "name": "skill-unused",
                "passed": true,
                "scored": true,
                "explanation": "Skill called 0x (expected 0..0)"
              }
            ]
          }
        ]
      },
      "aggregates": { "score": 1, "passRate": 1 }
    },
    {
      "name": "should-trigger",
      "arms": {
        "with": [
          {
            "score": 1,
            "passed": true,
            "costUsd": 0.0022869,
            "error": "exit 1: Reached maximum number of turns (3)",
            "graders": [
              {
                "name": "skill-used",
                "passed": true,
                "scored": true,
                "explanation": "Skill called 1x (expected 1..∞)"
              }
            ]
          }
        ]
      },
      "aggregates": { "score": 1, "passRate": 1 }
    }
  ],
  "aggregates": { "casesTotal": 2, "casesPassed": 2, "overallScore": 1, "overallPassRate": 1 }
}
```

Observed on that run: cases are listed in name order, the case score is `aggregates.score`
(the mean over runs), and the cost is the top-level `costUsd` (about half a cent on the small
model). The should-trigger run ended with a run `error` because the skill fired on turn one and
the agent used all three turns, yet its grader passed; the studio treats a spent turn budget as
noise, and any other run error as a case that was not observed.

With a cost ceiling that stops the suite early (`--max-cost-usd 0.001`) the tool exits 2 and
the document is `"partial": true, "partialReason": "cost_ceiling"` with only the cases that
finished, so `casesPassed` can equal `casesTotal` there. The studio checks `partial` before
the cases (fixture `__fixtures__/eval-cost-abort.json`).

| State             | Condition                                                                                                                                                                                                                                  |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `established`     | Both cases scored 1: the Skill tool fired on the should-trigger request and not on the unrelated one. All generated files equal the plan.                                                                                                  |
| `failed`          | The should-trigger case scored below 1, or the should-not-trigger case did (the gap names which), or a generated file differs from the plan (nothing is wrapped or run).                                                                   |
| `blocked`         | Exit 2 (cost ceiling) or any exit of 3 or more, a partial document, or a case that scored below 1 because a run errored for another reason (for example auth). Stderr and the partial cases are kept.                                      |
| `not-established` | No config entry, not built (a malformed marker block counts as missing), settings the spec refuses, Claude Code unavailable, or the result file missing, empty, unparsable, from another `schemaVersion`, or lacking one of the two cases. |

Evidence under `.work/skills-eval/`: the scaffolded `plugin/` directory, `result.json` (the
tool's own output, emptied before each run so an older result is never read), and
`check.json` (skill, state, argv, exit code, stderr and the observed lines). The tool also
writes `plugin/evals/results/<timestamp>/` with an HTML report. Output copied into the result
record is cut to 500 characters per line, and the cost is recorded in `observed`.

## Limits

- One run per case by default on the smallest permitted model. A pass shows the Skill tool
  fired on one request and not on one unrelated one. Other phrasings can still miss or
  over-trigger; raise `runs` or add requests to learn more.
- The check does not run the procedure. It does not prove the agent gathers the right
  evidence, writes `handoff.md` or builds the archive, nor that a bundle is correct.
- The cases grant only the Skill tool, so a triggered run cannot do the work and typically ends
  by spending its turns; that is expected and not counted against the skill.
- A skill carries no permissions and adds no tools. Nothing in the skill sends or publishes;
  the human who receives the bundle does that.
- Open question: whether to add a no-plugin baseline arm. `--ablation with-without` would show
  how often the agent runs the procedure unprompted, but it turns the Skill grader into an
  indicator, so it needs a second, differently graded case (for example an llm grader on the
  output) that this version does not have.
- The eval stands on a Claude Code feature (`claude plugin eval`, v2.1.269 or later). If its
  document changes `schemaVersion`, the check reports `not-established` instead of guessing.
