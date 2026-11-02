# Memory

Part of the [Harness Studio](../../README.md) documentation.

A session that ends takes its chat with it. A request, a `403` response and a check that the
report still existed are gone, and the next session cannot tell whether that path was tested.
Memory keeps research state in files so a later session can find it, open it and answer from it.
It does three things: preservation (the observation survives the session), discovery (a later
session knows where to look) and retrieval (it can read the record and cite it).

## Config

Stored in the app-owned target config under `components["memory"]`. Plan refuses with a 400 and
an example when the entry is absent; an empty object `{}` uses every default. Unknown keys are
rejected.

Proposed settings: the first thread's question is the target's task, tagged `detected`. The
directory, assessment and next action are the example's, tagged `default`.

| Field             | Required | Default                    | Meaning                                                     |
| ----------------- | -------- | -------------------------- | ----------------------------------------------------------- |
| `threadsDir`      | no       | `threads`                  | Repo-relative directory for `index.md` and `thr-NNN/`.      |
| `seed.question`   | no       | the target's `task`        | The first thread's question. Required when `seed` is given. |
| `seed.assessment` | no       | `Not assessed yet.`        | The first thread's current assessment.                      |
| `seed.nextAction` | no       | run the first atomic check | The first thread's one next action.                         |

```json
{
  "components": {
    "memory": {
      "threadsDir": "threads",
      "seed": {
        "question": "Can a user with the viewer role delete a report they should not control?",
        "assessment": "Not tested yet. No deletion path has been exercised against the target.",
        "nextAction": "Attempt one deletion request as a viewer in the isolated target and record it."
      }
    }
  }
}
```

### Proposing settings with Claude

The proposal prompt has Claude Code read the top level directories, `.gitignore`, the
`tsconfig.json` include list and any `docs/` or `notes/` directory first, then propose this
block. The answer is capped: `threadsDir` at most 40 characters; the seed question, assessment
and next action at most 160 each.

## Generated files

| Path                                     | Content                                                               |
| ---------------------------------------- | --------------------------------------------------------------------- |
| `<agentInstructionFile>`                 | A marker block `<!-- harness-studio:memory -->` (see below).          |
| `<threadsDir>/index.md`                  | The thread index: the discovery point, one table row per thread.      |
| `<threadsDir>/thr-001/index.md`          | The book's thread template, filled from the seed.                     |
| `<threadsDir>/thr-001/evidence/E-001.md` | The book's evidence template with a placeholder line in each section. |

The thread index is a heading, one sentence saying it is the discovery point, and a table:

```text
| id | status | question | next action | path |
```

Plan keeps the rows already in the index when the file they point to still exists, verbatim, and
drops rows whose file is gone. It adds a row for `thr-001` only when none exists. Plan lists the
directory by reading files, so a thread is listed only if its row is already in the index.

`thr-001/index.md` has the frontmatter `id: thr-001` and `status: active` and the sections
Question, Current assessment, Evidence (a link to `evidence/E-001.md`), Next action and Reopen
condition. `E-001.md` has the frontmatter `id`, `thread`, `target_revision` (written as
`fill in at test time`) and `configuration: local-test`, and the sections Conditions, Request,
Observed response, Target-state check and Limit.

Plan never overwrites an existing thread or evidence file. When `thr-001/index.md` or `E-001.md`
exists, the plan leaves it unchanged, whatever it contains. The studio's live check does not
read these files for their content; they are the agent's to edit.

The marker block tells the agent to:

- Read `<threadsDir>/index.md` before starting, and follow a thread's evidence links before
  re-testing.
- Write one evidence record per atomic check, with its conditions, request, observed response,
  target-state check, limit and the `target_revision`.
- Update the thread's row in the index when it finishes.
- Answer "what was tested" from the records and cite their paths.
- Preserve only the atomic re-test, not every request.
- Keep each index row to one line; detail belongs in the thread and its records.
- Do not record what the repo already says (structure, code, history); record what was tested,
  observed and left open, which a later session cannot derive.

## Live check

Evaluate is agent-dependent. It checks discovery from the files, then runs one fresh headless
Claude Code session to check retrieval.

1. **Discovery.** The instruction file's marker block must equal what plan generates now, so it
   names the index path, and the index must exist and list `thr-001`. Both are recorded in
   `observed`.
2. **Canary.** The studio writes a thread that exists in no chat. Under `.work/memory/` it
   writes `thr-check/index.md`, `thr-check/evidence/E-check.md` (whose Observed response is a
   fresh value `harness-studio-nonce-<12 hex>`) and `index.md`, a copy of the real index with
   one extra row for `thr-check-harness-studio`. The evidence lives under the studio folder's
   `.work/`: the app never writes into the repo, and the session starts in the studio folder
   with the repo added, so `.work/memory/index.md` resolves there.
3. **Run.** Task type `harness-check` (the policy's cheapest model), budget $0.30, tools
   `Read`, `Glob` and `Grep`, `dontAsk`, restricted, with a JSON schema for `tested`, `observed`
   and `source_path`. The prompt names `.work/memory/index.md` and asks what was tested in the
   canary thread and what was observed. It does not contain the value.
4. **Judge.** From the stream and the answer, not from the agent's say-so.

| State             | Condition                                                                                                                                                                                                                                        |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `established`     | Marker block as generated, index lists `thr-001`, the stream shows a `Read` of the canary evidence file, `observed` contains the value, and `source_path` ends with that file.                                                                   |
| `failed`          | The marker block differs from what plan generates, or the index has no `thr-001` row, or the agent answered without a `Read` of the evidence file, with a wrong value, or naming another file as its source.                                     |
| `not-established` | Not built (a malformed marker block counts as missing), no config entry, Claude Code unavailable, the run hit its budget or timeout or ended in error, no structured answer came back, or a work file could not be written. The reason is named. |

When Claude Code is unavailable the discovery facts are still recorded in `observed`, but the
result stays `not-established`.

Evidence under `.work/memory/`: the canary files and `check.json` (the value, the prompt, the
verdict, the tool calls and the structured output). The raw stream is under `.work/agent-runs/`
and is listed in the result's evidence paths.

## Limits

- The check names the index path in its prompt. It shows that the files can be followed from
  index to thread to evidence, not that an agent in a real session reads the index unprompted.
- One record is read. The check does not show that the agent picks the relevant thread among
  many, or that it writes a new evidence record after its own test.
- It does not judge whether the records are true or current. A record states its conditions
  and `target_revision`; comparing them to the present target is the agent's job.
- The canary and the real index are separate files, so the check does not touch the repo's
  threads.
