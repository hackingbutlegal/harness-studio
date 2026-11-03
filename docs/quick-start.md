# Quick start: a first evaluate in four API calls

Part of the [Harness Studio](../README.md) documentation. This uses a scratch git repo, the
`no-runtime` adapter (no containers), and a local static file server, so it needs no Docker and
no real target. It assumes the `HS` and `TOKEN` variables from [Install and run](install.md).
The same steps against a real compose target, with every option explained, are in the
[walkthrough](walkthrough.md).

In a second terminal, create the target and serve two JSON files from it:

```bash
mkdir -p /tmp/hs-demo/data && cd /tmp/hs-demo && git init -q
echo '{"service": "demo"}' > status.json
echo '{"status": "ok"}' > data/item.json
python3 -m http.server 8000 --bind 127.0.0.1
```

Back in the first terminal, confirm a config, plan, apply and evaluate:

```bash
curl -s "$HS/api/onboard" -H 'content-type: application/json' -H "x-harness-token: $TOKEN" \
  -d '{"confirm": {
    "id": "demo", "repoPath": "/tmp/hs-demo", "studioPath": "/tmp/hs-demo_studio",
    "usage": "run-from-studio", "label": "demo", "task": "quick start",
    "agentInstructionFile": "CLAUDE.md", "hooksFile": ".claude/settings.local.json",
    "orchestration": {"adapter": "no-runtime", "handle": {}},
    "containerEngine": "docker", "commandAllowlist": ["curl"],
    "readiness": [
      {"kind": "reach", "run": {"url": "http://127.0.0.1:8000/status.json",
        "identityField": "service", "identityEquals": "demo"}},
      {"kind": "tool", "run": {"command": "curl --version"}},
      {"kind": "normal-operation", "run": {"url": "http://127.0.0.1:8000/data/item.json",
        "identityField": "status", "identityEquals": "ok"}}
    ]}}'

PLAN=$(curl -s "$HS/api/plan" -H 'content-type: application/json' \
  -H "x-harness-token: $TOKEN" \
  -d '{"targetId": "demo", "component": "local-validation"}' | jq -r .id)

curl -s "$HS/api/apply" -H 'content-type: application/json' -H "x-harness-token: $TOKEN" \
  -d "{\"targetId\": \"demo\", \"planId\": \"$PLAN\"}"

curl -s "$HS/api/evaluate" -H 'content-type: application/json' -H "x-harness-token: $TOKEN" \
  -d '{"targetId": "demo", "component": "local-validation"}' | jq .state
```

The last call prints `"established"`. Now break the "dependency" while the app still answers:

```bash
mv /tmp/hs-demo/data/item.json /tmp/hs-demo/data/item.json.off
```

Run the evaluate call again. It prints `"blocked"`: the reach probe passes and the
normal-operation probe fails. That is the result the app is built around: the app answers, so a
health check would call it up, but a normal operation does not travel the dependency chain.

Nothing was written under `/tmp/hs-demo`. The full record is in
`/tmp/hs-demo_studio/.work/results/local-validation.json` and
`/tmp/hs-demo_studio/.work/setup-record.md`, and the generated check runs by hand with
`bash /tmp/hs-demo_studio/scripts/readiness.sh`.

To clean up, stop the file server, press Remove next to `demo` on the Targets page (or send
`DELETE /api/targets/demo` with the token), then remove `/tmp/hs-demo` and `/tmp/hs-demo_studio`
by hand: the app forgets the target but never deletes a studio folder.
