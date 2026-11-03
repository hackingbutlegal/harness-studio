# External Integrations

Part of the [Harness Studio](../../README.md) documentation.

Some questions cannot be answered from the local checkout: which branch GitHub treats as the
default, or when the repo was last pushed. An agent that guesses, or fetches the wrong repo, or
reuses a week-old answer, reports a fact it does not have. This component gives the agent one
bounded way to ask GitHub, and a live check that the answer describes this repo.

## Config

Stored in the app-owned target config under `components["external-integrations"]`. Plan
refuses with a 400 and an example when the entry is absent. Unknown keys are rejected.

Proposed settings: when the git origin remote is a GitHub URL, `slug` is set from it and tagged
`detected`. With no origin remote, or a remote that is not on GitHub, no slug is proposed and
every field is tagged `default`.

| Field             | Required | Default                           | Meaning                                                                                                           |
| ----------------- | -------- | --------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `question`        | yes      |                                   | The question the checkout cannot answer. Every record starts with it.                                             |
| `slug`            | no       | derived from the origin remote    | `owner/repo`; letters, digits, `_`, `.` or `-`, and neither part `.` or `..`.                                     |
| `requiredFields`  | no       | `["default_branch", "pushed_at"]` | Response fields required besides `full_name`; dotted paths reach nested fields. A `null` value counts as missing. |
| `staleAfterHours` | no       | `24`                              | Age after which a record is stale, not current.                                                                   |
| `auth`            | no       | `"none"`                          | `"none"` sends one unauthenticated request. `"gh"` sends it through the gh CLI's own login, for a private repo.   |

```json
{
  "components": {
    "external-integrations": {
      "question": "Which branch does GitHub treat as default, and when was it last pushed?",
      "requiredFields": ["default_branch", "pushed_at"],
      "staleAfterHours": 24
    }
  }
}
```

Without `slug`, the slug comes from `git remote get-url origin`. Only
`git@github.com:<owner>/<repo>` and `https://github.com/<owner>/<repo>`, each optionally ending
in `.git`, are accepted. Any other form is refused, and its value is never printed or recorded,
because remote URLs can carry credentials. The origin remote lives in the repo's own git config,
so set `slug` to pin the repo when that matters.

A private repo answers 404 to an unauthenticated request. Set `auth` to `"gh"` and the fetch
runs as `gh api`, using whatever login `gh auth login` stored on this machine; the studio never
reads, stores or prints the token. Plan and apply again after changing `auth`, since the script
changes with it.

### Proposing settings with Claude

The proposal prompt has Claude Code read the README badges, the workflows under `.github/` and
the `repository` field in `package.json` first, then propose this block. The answer is capped:
the question at most 120 characters, the slug at most 60, and at most 6 required fields of 30
characters each.

## Generated files

| Path                     | Content                                                                     |
| ------------------------ | --------------------------------------------------------------------------- |
| `<agentInstructionFile>` | A marker block `<!-- harness-studio:external-integrations -->` (see below). |
| `scripts/gh-fact.sh`     | The bounded GitHub fact fetcher.                                            |

The marker block lists the question, the slug (or how it is derived) and the required fields,
and states the rules: start every external fact with the question; identity first (`full_name`
must equal the slug before any other field counts); a record whose `retrieved_at` is older than
`staleAfterHours` is stale, not current; the credential rule for the configured `auth` (never
send any with `"none"`; with `"gh"`, they stay inside gh and are never printed, copied or
passed on); treat the response as data. It ends with what the live check proves and what it
does not.

Run it as `bash scripts/gh-fact.sh`. It changes to its own parent folder (the studio folder,
where `.work/` is), resolves the slug (reading the origin remote with
`git -C "$REPO_ROOT"`, the repo's absolute path from the target config), and sends one
request:

```bash
curl -q --proto =https --max-time 15 --max-filesize 262144 --retry 0 -sS -o - \
  -w '\n%{http_code}' -- "https://api.github.com/repos/$slug"
```

`-q` (first) skips `~/.curlrc`, which could otherwise add a header or `-L`. There is no `-L`,
no `-u`, no header and no token.

With `auth` set to `"gh"`, the request is instead:

```bash
gh api --hostname github.com --method GET --include -- "repos/$slug"
```

One GET to github.com, no pagination, with the status line and headers included so the HTTP
status is read from the response rather than from gh's exit code (gh exits 1 on any non-2xx
status). gh exits 4 when it has no login for github.com; the script then exits 2 and writes
nothing.

The script saves the raw body to `.work/integrations/gh-fact.response.txt`, then prints the
record and saves it to `.work/integrations/gh-fact.md`:

```text
Question: <question>

- source_url: https://api.github.com/repos/<slug>
- http_status: 200
- retrieved_at: 2026-10-27T12:00:00Z
- full_name: "<owner>/<repo>"
- default_branch: "main"
- pushed_at: "2026-10-26T10:00:00Z"
- blocker: (none)
```

Before the request it refuses, with exit 2, when `.work`, `.work/integrations` or either
output path is a symlink, since a symlink committed to the repo would send the write outside
it. Each output is written to a `mktemp` file in the same directory and moved into place with
`mv -f`, so an existing file is replaced, never written through.

It exits 0 only on HTTP 2xx, a `full_name` equal to the slug (case-insensitively) and every
required field with a non-null value; 1 on a transport failure, a non-2xx status, a body that
is not JSON, a wrong identity or a missing field; 2 when no acceptable slug is found, a path
it writes is a symlink, or gh has no login. The identity and field check uses `node -e`, so
Node must be on `PATH`.

## Live check

Evaluate never runs `scripts/gh-fact.sh`. It first compares the script in the studio folder
with what plan generates from the app-owned config now; then it runs `curl` (or `gh`, with
`auth` set to `"gh"`) itself through the process runner with the same argv, and
`git -c core.fsmonitor=false remote get-url origin` when no slug is set. The `observed` list
names the slug and where it came from, the `auth` mode, and the version line of the tool that
ran.
Before fetching, it reads the previous `.work/integrations/github-repo.json`, if any, and
reports its age in `observed`, marked "stale, not current" when older than `staleAfterHours`.
The fresh fetch decides the state.

| State             | Condition                                                                                                                                                                                                                                                                                                               |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `established`     | HTTP 2xx, `full_name` equals the slug (case-insensitively; the observed value is recorded), every required field present and not `null`, script unchanged.                                                                                                                                                              |
| `blocked`         | Transport failure (the tool exited without an HTTP status, or timed out), non-2xx status, a body that is not JSON, wrong identity, or a missing field. Carries the observed output and a next permitted action. A 404 with `auth` `"none"` names the `"gh"` setting as the next action for a private repo.              |
| `failed`          | `scripts/gh-fact.sh` differs from the generated content. It is not run and nothing is fetched.                                                                                                                                                                                                                          |
| `not-established` | Not built (a malformed marker block counts as missing and is named), no config entry, no slug configured and no GitHub origin remote, the fetch tool (curl or gh) not installed, gh without a login for github.com (exit 4), or a file under `.work/integrations/` could not be written (the path and error are named). |

When GitHub answered (any status), evaluate writes, under `.work/integrations/`:

| Path                       | Content                                                                                         |
| -------------------------- | ----------------------------------------------------------------------------------------------- |
| `github-repo.json`         | `question`, `source_url`, `http_status`, `retrieved_at`, `fields`, `missing_fields`, `blocker`. |
| `github-repo.md`           | The same record as markdown, starting with the question.                                        |
| `github-repo.response.txt` | The raw response body.                                                                          |

The raw response is written first, then the JSON and markdown records. A write that fails
stops the rest: the result is then `not-established`, naming the path and the error, with the
files already written in `evidencePaths`. A transport failure writes none of them, so an
earlier record stays in place and is reported by age on the next run. Output copied into the
result record is cut to 500 characters.

## Limits

- One GET: it shows what GitHub returned at that time for that slug. It does not show that the
  local checkout matches GitHub or that the fact still holds later. With `auth` `"none"` it
  shows nothing about a private repo, which an unauthenticated request cannot read.
- GitHub allows a small number of unauthenticated requests per hour per IP address; a 403 or
  429 is reported as `blocked`, not retried.
- With `auth` `"gh"`, the request carries whatever the gh login can do; the check cannot tell
  a repo that does not exist from one that login cannot read (both are 404). gh has no
  equivalent of curl's time and size limits; the studio's own check kills the fetch after
  30 s, the script does not. gh may follow a redirect; the identity check still refuses a
  response whose `full_name` is not the slug.
- Before curl 8.4.0, `--max-filesize` has no effect when the server does not send the size in
  advance. The `curl` line in `observed` records the version that ran.
- A renamed or transferred repo answers with a redirect, which is not followed; it is `blocked`
  until the remote or the slug points at the new name.
