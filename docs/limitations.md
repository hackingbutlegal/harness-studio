# Harness Studio known limitations

Part of the [Harness Studio](../README.md) documentation.

- Only the `compose` and `no-runtime` adapters exist. Dockerfile, dev-script, package task and
  Makefile candidates are detected and reported, but cannot be selected.
- Only one component, `local-validation`, is implemented.
- `POST /api/evaluate` runs synchronously in the request; it is not a job.
- Lab jobs cannot be cancelled once started.
- A failed `lab-start` job leaves its run record; `stop` is needed before the next `start`.
- `commandAllowlist` is documentation only, and `hooksFile` is stored but unused.
- Single process: pending plans and the job registry live in memory, so a server restart
  forgets unapplied plans and running jobs (job files on disk remain).
- Lab `stop` removes labeled containers but leaves the networks and volumes `up` created.
- Blocked records do not capture a container log tail.
- The spec's `justfile` wrapper around the scripts is not generated yet.
- A mismatch between the in-repo mirror and the app-owned config is not detected yet; the
  app-owned copy is always used.
