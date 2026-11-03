# Deterministic Tools

Part of the [Harness Studio](../../README.md) documentation.

Deterministic Tools answers one concrete code question, such as "where does `src/` call
`Process.Start`, `FromSqlRaw` or `ExecuteSqlRaw`?", with a named Semgrep rule instead of an
agent reading files by hand. The live check proves the rule matches its own regression cases,
that Semgrep scanned every file it was expected to scan, and that the source did not change
during the scan. A match is recorded for review. It is never counted as a finding.

## Config

The entry lives at `components["deterministic-tools"]` in the app-owned target config. Plan
refuses with a 400 and an example when it is missing.

Proposed settings: the first detected language with a template (TypeScript, JavaScript,
Python, C# or Go) supplies the rule, the extensions and the two regression snippets. The scan
path is the top-level directory that holds most of the language's tracked files (detection
records it as `languageDirs`), else `.`. Proposing reads no files. The language, the extensions
and a directory from detection are tagged `detected`; the patterns, message and
snippets come from the app's rule library and are tagged `default`. With no language that has a
template, the C# example below is proposed, all `default`.

```json
{
  "question": "Where does src/ call Process.Start, FromSqlRaw or ExecuteSqlRaw?",
  "rule": {
    "id": "process-and-raw-sql",
    "languages": ["csharp"],
    "patterns": ["Process.Start(...)", "$CTX.FromSqlRaw(...)", "$CTX.ExecuteSqlRaw(...)"],
    "message": "Process.Start or raw SQL call; it needs review and is not a finding"
  },
  "paths": ["src"],
  "extensions": [".cs"],
  "shouldMatch": "using System.Diagnostics;\nclass Example { void Run() { Process.Start(\"ls\"); } }",
  "shouldNotMatch": "class Example { void Run() { var name = \"Process.Start\"; } }"
}
```

| Field                          | Meaning                                                                       |
| ------------------------------ | ----------------------------------------------------------------------------- |
| `question`                     | The question the scan answers, written into the instruction block.            |
| `rule.id`                      | Lowercase slug; names every generated file.                                   |
| `rule.languages`               | Semgrep languages.                                                            |
| `rule.patterns`                | Semgrep patterns, combined with `pattern-either`.                             |
| `rule.message`                 | The rule's message.                                                           |
| `paths`                        | Scan roots, repo-relative and normalized (`src`, `src/Api`, a file, or `.`).  |
| `extensions`                   | Which tracked files under `paths` must be scanned; the first names the cases. |
| `shouldMatch`/`shouldNotMatch` | Regression cases: code the rule must match, and code it must not.             |

A scan root may not be absolute, contain `..`, start with `-`, end with `/`, or contain
`./`, `//`, a backslash or a control character.

### Proposing settings with Claude

The proposal prompt has Claude Code read the directory detection found most code in, the
`tsconfig.json` or `pyproject.toml` include list, and one real call site per pattern first, then
propose this block. The answer is capped: the question at most 120 characters, the id at most
40, at most 2 languages of 10, 5 patterns of 60, a message of 100, 3 paths of 40, 4 extensions
of 8, `shouldMatch` at most 240 and `shouldNotMatch` at most 160.

## Generated files

| Path                                        | Content                                                   |
| ------------------------------------------- | --------------------------------------------------------- |
| `<agentInstructionFile>`                    | A `deterministic-tools` marker block (see below).         |
| `.semgrep/<id>.yml`                         | One `INFO` rule with the patterns under `pattern-either`. |
| `.semgrep/tests/<id>/should-match<ext>`     | The `shouldMatch` snippet.                                |
| `.semgrep/tests/<id>/should-not-match<ext>` | The `shouldNotMatch` snippet.                             |
| `scripts/scan-<id>.sh`                      | The same scan the live check runs; writes the raw JSON.   |

The scan script records its own parent folder as `STUDIO_ROOT`, then runs
`REPO_ROOT='<repoPath>'` and `cd "$REPO_ROOT"`: Semgrep runs in the target repo over the
configured scan roots with the rule file `"$STUDIO_ROOT"/.semgrep/<id>.yml`, and the raw JSON
goes to `"$STUDIO_ROOT"/.work/scans/<id>.raw.json`.

The regression cases sit under a `tests/` directory, which Semgrep's default ignore list
skips, so a normal scan does not pick them up; the check names them explicitly, and Semgrep
scans files named on the command line whatever the ignore rules say. They are also excluded
from the expected files and from the inventory when a scan root covers them.

The same ignore list hides expected files under directories such as `test/`, `tests/` or
`mocks/` in the target. When the first scan leaves expected files unscanned, the check runs a
second pass that names those files (up to 500 of them) and merges the two outputs; the raw
JSON of the second pass goes to `.work/scans/<id>.named.raw.json`, and the observed lines say
how many files it covered. A file the second pass still misses stays in `not_scanned`.

The instruction block names the question and the rule, says to answer the question with the
scan rather than by reading files, says a match is not a finding, says `analysis_status` and
`needs_review` are separate (skip review only when the analysis is `complete` and
`needs_review` is `false`), and states what the check does not prove.

The scan runs:

```text
semgrep scan --config .semgrep/<id>.yml --json --metrics=off --disable-version-check \
  --no-rewrite-rule-ids --disable-nosem <paths...>
```

`--no-rewrite-rule-ids` keeps `check_id` equal to the declared id. `--disable-nosem` stops a
`nosemgrep` comment in the target from hiding a match. Semgrep calls git in the target repo,
so the check (and the script) sets `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.fsmonitor
GIT_CONFIG_VALUE_0=false`, the same guard the app's own git calls use.

The script exits 1 without scanning when `.work`, `.work/scans` or
`.work/scans/<id>.raw.json` is a symlink, since a committed one could point outside the
repo. It writes the JSON to a `mktemp` file in `.work/scans` and renames it into place, so
a failed scan keeps the previous output and leaves no partial file.

## The live check

The app runs argv directly; it never runs `scripts/scan-<id>.sh`. The rule is named by its
absolute path in the studio folder; the regression scan runs in the studio folder, where the
two cases live next to the rule, and the scan of the configured roots runs in the repo, which
is read and never written. In order:

1. Not built (no config entry, no marker block, a malformed marker block, or a generated
   file missing): `not-established`. A malformed block is named with the reason; fix the
   markers by hand, then generate and apply.
2. Any generated file, or the marker block, differs from what plan produces now: `failed`,
   naming each file. Nothing runs.
3. `semgrep --version` fails: `not-established` ("semgrep is not installed; install it and
   re-run").
4. Source state before: HEAD, a hash of the untracked, not-ignored files under the scan
   roots (`git ls-files --others --exclude-standard`, entries under `.work/` dropped, since
   the check writes there), and a SHA-256 of each expected file. Expected files are
   `git ls-files` under `paths` (literal pathspecs) with a configured extension. One that
   is tracked but missing on disk (deleted, or outside a sparse checkout) is recorded as
   missing. A git failure, or no tracked file at all: `not-established`.
5. Regression run over the two cases. A scan error or a case Semgrep did not scan: `blocked`.
   No match on should-match, or a match on should-not-match: `failed`. The main scan does
   not run.
6. The main scan over `paths`, saved raw to `.work/scans/<id>.raw.json`.
7. After each of the two scans the rule and both cases are read again and compared with
   what plan produces. Any difference: `blocked` ("rule or regression files changed during
   the scan"), with no inventory, since Semgrep may have read the changed file.
8. Each match's complete expression is read from the file between the reported byte
   offsets; the start must agree with the reported line and column.
9. Source state after, compared with the state before.

| State             | Condition                                                                  |
| ----------------- | -------------------------------------------------------------------------- |
| `established`     | No errors, every expected file scanned, source unchanged, any match count. |
| `blocked`         | A scan ran and hit one of the blockers below.                              |
| `failed`          | A drifted generated file, or a failing regression case.                    |
| `not-established` | Not built, semgrep missing, a git failure, no expected files, or unsaved.  |

"Unsaved" means `writeWorkFile` refused or failed to write `.work/scans/<id>.raw.json`,
`.work/scans/<id>.regression.raw.json` or `.work/scans/<id>.json` (for example through a
symlink under `.work/`). The `gap` names the path and the error, since the file on disk is
then missing or left from an earlier run. For the scan record, `interpreted` also says how
the check had ended before the save failed.

### Git commands

The check runs git only as `git -C <repo> -c core.fsmonitor=false` followed by
`ls-files -z -- <paths>` (tracked files, read from the index),
`ls-files --others --exclude-standard -z -- <paths>` (untracked files, from a directory walk
that reads the ignore files), or `rev-parse HEAD`. None of them compares worktree content
with the index, so no repo-configured clean or smudge filter, textconv or external diff
runs; they update no refs, so no hook runs; they use no network or pager; and fsmonitor is
forced off. The check does not use `git status`: for a file whose stat data changed, status
re-hashes the content through the repo's clean filter, which is a program named in the
repo's git config. A per-file SHA-256 finds content changes instead. Semgrep may run git
itself; for those calls only fsmonitor is forced off.

The blockers are: Semgrep exit 2 or higher, any `errors[]` entry, output that is not
Semgrep's JSON, a rule or case that changed during a scan, a match span that does not fit
the file, an expected file that was not scanned, a tracked file missing from the working
tree, and a source change during the scan. Each is listed with a next permitted action; the
first is the record's `gap`.

## The saved comparison

Every evaluation with a config entry writes `.work/scans/<id>.json`, so a stale result never
outlives the run that replaced it; when that write fails the result is `not-established`
(see above):

```json
{
  "analysis_status": "complete",
  "coverage_complete": true,
  "needs_review": true,
  "reason": "2 matches need review; a match is not a finding",
  "matches": [
    {
      "path": "src/Jobs/Runner.cs",
      "api": "process-and-raw-sql",
      "expression": "Process.Start(\"ls\")"
    },
    {
      "path": "src/Jobs/Runner.cs",
      "api": "process-and-raw-sql",
      "expression": "Process.Start(\"ls\")"
    }
  ],
  "positions": [
    { "path": "src/Jobs/Runner.cs", "line": 3 },
    { "path": "src/Jobs/Runner.cs", "line": 4 }
  ],
  "not_scanned": []
}
```

- `analysis_status` is `complete`, `blocked` (a scan ran and hit a blocker) or `not-run` (the
  check stopped before any scan, or on a failed regression case).
- `needs_review` is `true` when any match was seen, `false` only for a complete analysis with
  no matches, and `null` otherwise.
- `matches` are keyed on (path, API, complete matched expression), sorted by path and offset,
  with duplicates kept. `positions[i]` is where `matches[i]` starts, kept apart so a moved
  line does not change the key.
- `not_scanned` lists the expected files Semgrep did not scan even when named in the second
  pass (a size limit, an extension its languages do not cover), or tracked files missing from
  the working tree. Either makes `coverage_complete` false and the analysis `blocked`.

## Limits

- A match is a syntactic hit, not attacker control, reachability or impact. No match is not
  proof the API is absent in forms the patterns miss.
- Coverage counts tracked files only. Untracked files Semgrep scans can add matches, but are
  watched by name (through `git ls-files --others`), not by content.
- Changes are found by comparing before and after. A rule, case or source file that is
  edited and then restored while a scan runs is not detected.
- Semgrep's own `extra.lines` snippet reads "requires login" in logged-out runs since
  1.100.0, so the expression comes from the file's bytes. The check assumes byte offsets count
  from the first byte of the file; a match whose offset disagrees with its reported column is
  refused, which catches an offset counted from after a byte order mark on every line but the
  first.
