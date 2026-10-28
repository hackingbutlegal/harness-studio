# Harness Studio API reference

Part of the [Harness Studio](../README.md) documentation.

## Routes

| Route                                      | Tier       | Body or query                   | Returns                                                     |
| ------------------------------------------ | ---------- | ------------------------------- | ----------------------------------------------------------- |
| `POST /api/onboard`                        | read       | `{ repoPath }`                  | The detected draft config                                   |
| `POST /api/onboard`                        | write      | `{ confirm }`                   | `{ stored, notes }`                                         |
| `POST /api/plan`                           | write      | `{ targetId, component }`       | The plan with a unified diff per changed path               |
| `POST /api/apply`                          | write      | `{ targetId, planId }`          | `{ applied }` or a refusal                                  |
| `POST /api/lab`                            | run        | `{ targetId, action }`          | Status, plus a `jobId` for `start` and `stop`               |
| `POST /api/evaluate`                       | run        | `{ targetId, component }`       | The result record                                           |
| `POST /api/evaluate-all`                   | run        | `{ targetId }`                  | The summary, `ranAt`, `targetRevision` and `reportPath`     |
| `GET /api/jobs/:id`, `POST /api/jobs/:id`  | read / run | `{ action: "cancel" }` for POST | Server-sent events; cancel result                           |
| `GET /api/targets`                         | read       |                                 | `[{ id, label, repoPath, task }]`, or `{ id, error }` items |
| `GET /api/targets/:id`                     | read       |                                 | `{ config, components, summary }`; runs no processes        |
| `GET /api/targets/:id/file?path=.work/...` | read       | `path` must start with `.work/` | `{ path, content, truncated }`, at most 256 KiB of text     |

`component` is one of `local-validation`, `external-integrations`, `operational-interfaces`,
`context-management` or `deterministic-tools`.

**Evaluate all** evaluates every built component in dependency order, lists a component that
is not built without running it, records a component whose evaluation throws as
`not-established` with the error, and writes `.work/evaluation-YYYY-MM-DD.md` (UTC date; a
later run that day replaces it). The summary holds one row per component, the count per state,
the top gap (the gap on the component with the most dependents, then the most severe state)
and the baseline line, which is "not measured" until a baseline is captured.

**Target view** reads each component's `.work/results/<component>.json`; a result that is not
valid JSON or not a valid record is shown as `resultError`, never trusted.

## Response mapping

| Status | Body                                                   | When                                                         |
| ------ | ------------------------------------------------------ | ------------------------------------------------------------ |
| 200    | handler result                                         | Success, and also a handler-level refusal (see below).       |
| 400    | `{ "error": "..." }`                                   | Invalid JSON, a validation failure, or a bad confirm config. |
| 401    | `{ "refused": "unauthorized", "reason": "..." }`       | Token, `Host` or `Origin` check failed.                      |
| 404    | `{ "error": "..." }`                                   | Unknown job id, target id or `.work/` file.                  |
| 415    | `{ "error": "content-type must be application/json" }` | POST without a JSON `Content-Type`.                          |
| 500    | `{ "error": "..." }`                                   | Any other failure.                                           |

Details:

- **400.** A body that is not JSON gets the fixed message `request body must be valid JSON`.
  Onboard detection refuses a relative `repoPath` and asks for an absolute one.
  A validation failure names the route and each failing field. Confirm also returns 400 for a
  missing `repoPath` directory or a compose `handle` missing `file` or `project`.
- **401.** Missing or wrong token, a non-loopback `Host`, a missing `Host` on a write or run
  call, or a non-loopback `Origin`.
- **500.** For example, no stored config for the `targetId` on a POST route, or detection on
  a missing `repoPath`.

## Refusals

Refusals from the safety rules (stale plan, run already recorded, nothing to stop, lab job
cancel) are returned with status 200 as `{ "refused": "<value>", "reason": "..." }`, so check
the body, not only the status. `<value>` depends on the route: the plan id or a file path for
apply, the target id for lab, the job id for jobs.

Failures inside a lab job (the compose adopt guard, a compose error, a timeout) are not
`refused` bodies. They show up as the job's `error` state, in the job stream and in
`.work/jobs/<id>.json`.
