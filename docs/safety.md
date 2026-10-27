# Harness Studio safety model

Part of the [Harness Studio](../README.md) documentation.

The target repo is treated as untrusted. These controls are enforced on the server, not in a
UI:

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
  in-repo `.work/harness-studio.json` is a mirror for people to read.
- **Content-addressed two-phase apply.** A plan's id is a hash of its changes, and it records
  a SHA-256 of every base file. Apply recomputes the id, rechecks every base hash before the
  first write, and refuses if anything changed. Plans are scoped to the target and its repo
  path.
- **Repo path containment and symlink refusal.** Repo file access (the instruction file,
  scripts, setup record and mirror) takes repo-relative paths only, refuses absolute paths and
  `..` escapes, refuses paths that resolve outside the repo through a symlink, and never writes
  through a symlink. These writes go to a fresh temp file (`<path>.<pid>.<uuid>.tmp`, opened
  exclusively) and are renamed into place. `.work/` is created component by component with
  `lstat`, refusing any symlinked part.
- **Results the app wrote.** When the app writes `.work/results/<component>.json` it stores
  the file's SHA-256 in `~/.harness-studio/targets/<id>.results.json`. The dashboard and the
  panel show a result only when the file still has that hash and names its own component; a
  file the target planted or edited is shown as not written by this app. An evaluation that
  throws is recorded as `not-established` with the error, so an older result never stays
  current.
- **`.work/` paths refuse symlinks.** Evidence writes, the report, result reads and the
  file view walk every part of the path under the repo with `lstat` and refuse a symlink at
  any level, so a committed `.work/x -> ../.git` link is not followed even though it stays
  inside the repo.
- **Commands you configure run with the repo's tools.** Probe, recipe and filter commands
  run in the target repo with `core.fsmonitor` forced off, but `git` still honors the rest
  of the repo's config (for example `diff.external`), and a command naming a repo file (such
  as `./gradlew` or `make`) runs that file. Configure only commands you would run by hand in
  that checkout.
- **Other `.work/` writes.** Job and result files are written atomically after the `.work/`
  directory has been checked. The compose override `.work/compose-override.<runId>.yml` is a
  plain write with no temp file or symlink check; its random run id in the file name is the
  only protection.
- **`.git/info/exclude`.** The path comes from `git rev-parse --git-path info/exclude` with
  fsmonitor off. A symlinked exclude file or `info/` directory is refused. An exclude path
  outside the repo is refused, except when the repo's `.git` is a regular file (a worktree or
  submodule pointer), in which case the path git reports is used. The file is replaced
  atomically and keeps its permission bits.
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
  600 s, compose `stop` 120 s, `rm` and queries 60 s, the git exclude lookup 30 s.
- **Untrusted output is text.** Probe output and target responses are truncated, have line
  terminators neutralized, and are written as bullet text. Config values containing a
  harness-studio marker are rejected so the marker block stays well-formed.
