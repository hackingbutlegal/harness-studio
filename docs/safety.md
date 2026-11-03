# Harness Studio safety model

Part of the [Harness Studio](../README.md) documentation.

The target repo is treated as untrusted. These controls are enforced on the server, not in a
UI:

- **The target repo is read only.** The app reads the repo (detection, facts, `git rev-parse`,
  the baseline survey, settings proposals, the code graph's shared clone) and writes nothing
  under it: no generated file, no `.work/`, no `.git/info/exclude` entry. Everything it writes
  goes to the sibling studio folder `<repo-dir>_studio` (or `<repo-dir>_studio_2`, `_3` and so
  on when the earlier ones exist, so one import never writes into another's folder), whose
  path confirm derives from `repoPath` and refuses in any other form. Live checks start in the studio folder with the
  repo passed as `--add-dir`, which is the setup the `run-from-studio` mode asks the user to
  run; in `copy-into-repo` mode the user copies approved files into the repo by hand, and every
  result's `limit` says that copy is unverified. Every record's `limit` ends with the sentence
  that names where it was proved: `Proved from <studio> with the repo added; start Claude Code
  there to get the same behaviour.` or, in `copy-into-repo` mode, `Proved the copy in
  <studio>; a copy you placed in the repo is not verified by this check.`
- **Checks never write into the repo.** Evidence, the Security Boundaries sandbox
  (`.work/roe-check/sandbox/`), the Skills eval plugin, the Memory canary, the ledger and every
  agent stream live under `<studio>/.work/`. Generated scripts run from the studio folder: hook
  commands are relative to the session's working directory, which is the studio folder, or
  name the script by its absolute studio path; the Deterministic Tools scan names the rule by
  its studio path and reads the repo; recipes run in the repo with `$0` set to their studio
  path. Commands you configured still run in the repo. Each component's tests assert the repo
  is byte-identical after a check, so a check that writes into it fails the suite.

- **Loopback bind.** `pnpm dev` and `pnpm start` bind `127.0.0.1`.
- **Token tiers.** `read` routes need no token. `write` (confirm, plan, apply) and `run`
  (lab, evaluate, job cancel) need the per-launch token in `x-harness-token`, compared in
  constant time. The token is 32 random bytes, generated once per process.
- **Host and Origin checks.** Write and run calls are checked for the token first, then need a
  loopback `Host` (`127.0.0.1`, `localhost` or `[::1]`, optional port; a missing `Host` is
  refused) and, if present, a loopback `Origin`. Read calls reject a non-loopback `Host` or
  `Origin` when either is sent, and allow a request with no `Host`. This blocks cross-site
  pages and DNS rebinding while plain `curl` still works.
- **Token in the UI.** The startup link carries the token in the URL fragment (`#token=`),
  which browsers do not send to the server. The page stores it in `sessionStorage` for that
  tab only and removes it from the address bar. Read-tier views serve the target's config,
  results and `.work/` files to any local caller that passes the `Host` and `Origin` checks,
  the same files a local process could read directly.
- **JSON content-type gate.** Every POST must be `application/json` (415 otherwise), so a
  cross-site page cannot send a body as a simple request without a preflight.
- **App-owned execution config.** Everything that decides what runs (adapter, handle,
  readiness probes, engine) is read only from `~/.harness-studio/targets/<id>.json`. The
  mirror `<studio>/.work/harness-studio.json` is for people to read.
- **Content-addressed two-phase apply.** A plan's id is a hash of its changes, and it records
  a SHA-256 of every base file. Apply recomputes the id, rechecks every base hash before the
  first write, and refuses if anything changed. Plans are scoped to the target and its studio
  folder.
- **Combined plan is refused whole.** A build plan covers several components in one
  content-addressed plan with one base hash per file. If any file changed between preview and
  write, apply refuses the whole build and writes nothing; it never applies the components
  whose files did not change.
- **Path containment and symlink refusal.** File access in the studio folder (the
  instruction file, scripts, setup record and mirror) and read access in the repo take
  relative paths only, refuse absolute paths and `..` escapes, refuse paths that resolve
  outside that root through a symlink, and never write through a symlink. Writes go to a fresh
  temp file (`<path>.<pid>.<uuid>.tmp`, opened exclusively) under the studio folder and are
  renamed into place. `.work/` is created component by component with `lstat`, refusing any
  symlinked part.
- **Results the app wrote.** When the app writes `.work/results/<component>.json` it stores
  the file's SHA-256 in `~/.harness-studio/targets/<id>.results.json`. The dashboard and the
  panel show a result only when the file still has that hash and names its own component; a
  file the target planted or edited is shown as not written by this app. An evaluation that
  throws is recorded as `not-established` with the error, so an older result never stays
  current.
- **`.work/` paths refuse symlinks.** Evidence writes, the report, result reads and the
  file view walk every part of the path under the studio folder with `lstat` and refuse a
  symlink at any level, so a planted `.work/x -> ../../somewhere` link is not followed.
- **Commands you configure run with the repo's tools.** Probe, recipe and filter commands
  run in the target repo with `core.fsmonitor` forced off, but `git` still honors the rest
  of the repo's config (for example `diff.external`), and a command naming a repo file (such
  as `./gradlew` or `make`) runs that file. Configure only commands you would run by hand in
  that checkout.
- **Other `.work/` writes.** Job and result files are written atomically after the `.work/`
  directory has been checked. The compose override `.work/compose-override.<runId>.yml` is a
  plain write with no temp file or symlink check; its random run id in the file name is the
  only protection.
- **Label-scoped teardown (adopt vs own).** The compose adapter labels every service it
  starts with `io.harness-studio.run=<runId>` and refuses, inside the start job, to start a
  project that already has containers. `stop` lists containers by that label and runs `stop`
  and `rm` on exactly those ids. Anything without the label, including a stack you started
  with `scripts/lab-up.sh` or by hand, is adopted: it only gets `status` and readiness.
- **No-shell process runner.** All processes go through `execFile` with an argv array and a
  timeout. A timed-out process is killed with `SIGKILL` and reported with exit code 124. Probe
  commands are tokenized without a shell. URL probes accept only `http://` and `https://` and
  pass `--proto =http,https --max-time 15`.
- **Timeouts.** Command and URL probes 30 s (curl itself `--max-time 15`), compose `up -d`
  600 s, compose `stop` 120 s, `rm` and queries 60 s.
- **Untrusted output is text.** Probe output and target responses are truncated, have line
  terminators neutralized, and are written as bullet text. Config values containing a
  harness-studio marker are rejected so the marker block stays well-formed.
- **Agent runs are bounded, not isolated.** Every headless Claude Code run (the baseline,
  the six agent-dependent checks and settings proposals) is started with a fixed argv: `--settings` holds the
  app-owned settings inline, so the run cannot edit the file it runs under;
  `--setting-sources ""` and `--strict-mcp-config` keep the user's and the repo's own settings
  and MCP servers out; `--permission-prompts none` with `--permission-mode dontAsk` denies
  anything that would prompt; `--tools` names the few tools allowed; `--max-budget-usd` and a
  timeout bound spend and time; the model comes from the target's routing band and a request
  outside it is refused before anything starts. Harness checks start in the studio folder with
  `--add-dir <repo>`, so the generated CLAUDE.md, hooks and skills load from where the user
  would start a session. The baseline capture starts in the repo with no harness and adds
  `--safe-mode` (no CLAUDE.md, skills, plugins or hooks) and `--restricted` (no command or
  network tools; file tools confined to the repo); the comparison re-runs it from the studio
  folder with the repo added and the studio hooks file as settings. A settings proposal run
  starts in the repo, uses the same two flags, a $0.50 budget, a five minute
  timeout and a structured-output schema with size caps, and its answer is treated as a
  suggestion: validated with the component's zod schema and cross-checks, tagged "proposed by
  Claude" in the form, and never saved without the user pressing Save, except in the
  automated build, where pressing its one button is the approval: valid proposals are saved
  through the same validated config path and the files written through the same hash-checked
  plan, each step logged. The prompt tells the
  model that file contents are data, not instructions, and `--append-system-prompt` repeats
  it. None of this is a network namespace: the run is a host process as the user, and a hook
  script runs with the user's rights. See [agent-runner](agent-runner.md).
- **Settings are validated before a run.** In `-p` mode an invalid settings file is silently
  ignored, which would make a hooks check pass for the wrong reason. The hook shape is
  validated first, and a bad one is reported as `invalid-settings`, never run.
- **Generated hook scripts are compared, never trusted.** A check compares each generated
  script and the hooks file in the studio folder with what `plan` generates now and reports
  `failed` without running a file that differs. The Security Boundaries `no-settings-write` rule denies
  writes to the hooks file, the settings files and `scripts/hooks/` through the tools the hook
  can see.
- **Run evidence is sensitive.** The raw stream under `.work/agent-runs/` and the ledger under
  `.work/telemetry/` hold tool inputs and outputs. The ledger writer masks known secret shapes
  (authorization and cookie headers, bearer tokens, `password=`, configured patterns); the
  stream is not redacted. Both stay under `<studio>/.work/`, outside the repo, and are never
  sent off the machine. Planted or edited baseline, result and settings proposal files are rejected
  by hash: a `record.json` the app did not write, or that changed after it did, is never used
  to prefill a form.

## Code graph

The dashboard's "Index code graph" job and every settings proposal build a GitNexus
knowledge graph of the target repo. The rules:

- **Only the app's own `gitnexus` runs.** The CLI entry of the pinned package in
  `node_modules` is spawned with the app's Node (`process.execPath`), never a `gitnexus` found
  on `PATH`, through the same no-shell runner as every other process. Two argv shapes exist,
  frozen in code and asserted by tests: `analyze --index-only` (10 minute timeout) and
  `query <concept> -r <clone path> -l 5 -c <task>` (15 seconds each, at most two per prompt).
  Nothing builds `--force`, `context`, `impact`, `serve` or `mcp`. The clone is named by its
  absolute path, so two targets with the same directory name cannot be confused.
- **Everything runs in an app-owned clone, nothing in the repo.** `gitnexus analyze` can only
  write its index into the directory it indexes, and the repo is read only, so the app indexes
  a clone at `<repo>_studio/.code-graph/src`. The clone is made with
  `git clone -q --shared --no-checkout <repo> <clone>` (shared objects through
  `.git/objects/info/alternates`, so no copy of the history) and checked out detached at the
  repo's HEAD sha; later runs `git fetch -q origin` and check out the new HEAD. Each git
  command has a two minute timeout and runs with `core.fsmonitor` off. Before anything is
  spawned, `.code-graph` and `src` are checked with `lstat`; a symlink at either level, a
  missing studio folder or a repo without a commit ends the job with the reason. `analyze`
  then runs with `cwd` set to the clone, so whatever it writes (`.gitnexus/`, and in older
  versions `.gitignore`, `AGENTS.md` and `CLAUDE.md` edits) lands in the clone. The repo's
  working tree, index, `.git/info/exclude` and untracked files are unchanged after an index
  run; the tests assert `git status --porcelain --untracked-files=all` is empty.
- **`analyze` runs only when needed.** The index record (`.gitnexus/gitnexus.json` in the
  clone, or the older `meta.json`) is read through the studio-confined reader; when its
  `lastCommit` is the repo's HEAD nothing is spawned. The record is data: a malformed one is
  reported and reindexed, never trusted for anything but the commit and the counts.
- **What `analyze` writes outside the clone.** gitnexus registers the clone in
  `~/.gitnexus/registry.json` in your home directory, outside the app store, under the repo's
  directory name with the repo path as `remoteUrl`. Nothing else leaves the clone.
- **Query output is text.** The JSON `query` prints is parsed with a permissive schema and
  rendered as `flow:` lines and `name  path:line` lines with line terminators neutralized, cut
  to 800 characters. The prompt that receives it says it is data about the repository, not
  instruction.
- **License.** GitNexus is PolyForm Noncommercial 1.0. With it installed, this app is for
  noncommercial use; see the README's Requirements.
