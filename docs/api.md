# Harness Studio API reference

Part of the [Harness Studio](../README.md) documentation.

## Response mapping

| Status | Body                                                   | When                                                         |
| ------ | ------------------------------------------------------ | ------------------------------------------------------------ |
| 200    | handler result                                         | Success, and also a handler-level refusal (see below).       |
| 400    | `{ "error": "..." }`                                   | Invalid JSON, a validation failure, or a bad confirm config. |
| 401    | `{ "refused": "unauthorized", "reason": "..." }`       | Token, `Host` or `Origin` check failed.                      |
| 404    | `{ "error": "unknown job id ..." }`                    | Jobs route only.                                             |
| 415    | `{ "error": "content-type must be application/json" }` | POST without a JSON `Content-Type`.                          |
| 500    | `{ "error": "..." }`                                   | Any other failure.                                           |

Details:

- **400.** A body that is not JSON gets the fixed message `request body must be valid JSON`.
  A validation failure names the route and each failing field. Confirm also returns 400 for a
  missing `repoPath` directory or a compose `handle` missing `file` or `project`.
- **401.** Missing or wrong token, a non-loopback `Host`, a missing `Host` on a write or run
  call, or a non-loopback `Origin`.
- **500.** For example, no stored config for the `targetId`, or detection on a missing
  `repoPath`.

## Refusals

Refusals from the safety rules (stale plan, run already recorded, nothing to stop, lab job
cancel) are returned with status 200 as `{ "refused": "<value>", "reason": "..." }`, so check
the body, not only the status. `<value>` depends on the route: the plan id or a file path for
apply, the target id for lab, the job id for jobs.

Failures inside a lab job (the compose adopt guard, a compose error, a timeout) are not
`refused` bodies. They show up as the job's `error` state, in the job stream and in
`.work/jobs/<id>.json`.
