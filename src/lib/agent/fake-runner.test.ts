import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { FAKE_MODEL_IDS, fakeHost, fakeRunner, unavailableHost } from "@/lib/agent/fake-runner";
import { PolicyRefusal } from "@/lib/agent/policy";
import type { AgentRunRequest, PluginEvalRequest, SettingsJson } from "@/lib/agent/types";

let repo: string;

beforeEach(async () => {
  repo = await mkdtemp(join(tmpdir(), "fake-runner-"));
});

afterEach(async () => {
  await rm(repo, { recursive: true, force: true });
});

function request(settings?: SettingsJson): AgentRunRequest {
  return {
    purpose: "hooks-check",
    taskType: "harness-check",
    cwd: repo,
    workDir: join(repo, ".work"),
    prompt: "Run echo hi with Bash, then reply done.",
    model: "haiku",
    maxBudgetUsd: 0.25,
    tools: ["Bash"],
    permissionMode: "dontAsk",
    ...(settings === undefined ? {} : { settings }),
  };
}

const command = (event: string, cmd: string, matcher?: string) => ({
  hooks: {
    [event]: [
      { ...(matcher === undefined ? {} : { matcher }), hooks: [{ type: "command", command: cmd }] },
    ],
  },
});

describe("fakeRunner hooks", () => {
  it("runs a PostToolUse hook for real with Claude Code's payload fields", async () => {
    const run = fakeRunner({
      toolCalls: [{ name: "Bash", input: { command: "echo hi" }, output: "hi" }],
    });
    const result = await run(request(command("PostToolUse", "cat > post.json", "Bash")));

    const payload = JSON.parse(await readFile(join(repo, "post.json"), "utf8"));
    expect(payload).toMatchObject({
      hook_event_name: "PostToolUse",
      tool_name: "Bash",
      tool_input: { command: "echo hi" },
      tool_response: { stdout: "hi", stderr: "", interrupted: false },
      tool_use_id: result.toolCalls[0]?.toolUseId,
      session_id: result.sessionId,
      cwd: repo,
      permission_mode: "dontAsk",
    });
    expect(result.hooks).toEqual([
      expect.objectContaining({ hookName: "PostToolUse:Bash", exitCode: 0, outcome: "success" }),
    ]);
    expect(result.toolCalls[0]?.model).toBe(FAKE_MODEL_IDS.haiku);
  });

  it("denies the tool when a PreToolUse hook exits 2 and skips PostToolUse", async () => {
    const settings = {
      hooks: {
        PreToolUse: [
          {
            matcher: "Bash",
            hooks: [{ type: "command", command: "echo 'no sudo here' >&2; exit 2" }],
          },
        ],
        PostToolUse: [{ hooks: [{ type: "command", command: "touch post-ran" }] }],
      },
    };
    const run = fakeRunner({ toolCalls: [{ name: "Bash", input: { command: "sudo true" } }] });
    const result = await run(request(settings));

    expect(result.toolResults).toEqual([
      { toolUseId: result.toolCalls[0]?.toolUseId, isError: true, content: "no sudo here\n" },
    ]);
    expect(result.permissionDenials).toEqual([
      { toolName: "Bash", toolInput: { command: "sudo true" } },
    ]);
    expect(result.hooks).toEqual([expect.objectContaining({ exitCode: 2, outcome: "blocking" })]);
    await expect(readFile(join(repo, "post-ran"))).rejects.toThrow("ENOENT");
  });

  it("does not deny on PreToolUse exit 1", async () => {
    const run = fakeRunner({ toolCalls: [{ name: "Bash", input: { command: "ls" } }] });
    const result = await run(request(command("PreToolUse", "exit 1")));
    expect(result.toolResults[0]?.isError).toBe(false);
    expect(result.hooks[0]).toMatchObject({ exitCode: 1, outcome: "non-blocking-error" });
  });

  it("captures SessionStart stdout and fires only hooks whose matcher matches", async () => {
    const settings = {
      hooks: {
        SessionStart: [{ hooks: [{ type: "command", command: "echo context-loaded" }] }],
        PostToolUse: [
          { matcher: "Edit|Write", hooks: [{ type: "command", command: "touch edited" }] },
        ],
      },
    };
    const run = fakeRunner({ toolCalls: [{ name: "Bash", input: { command: "ls" } }] });
    const result = await run(request(settings));
    expect(result.hooks).toEqual([
      expect.objectContaining({ hookName: "SessionStart", stdout: "context-loaded\n" }),
    ]);
    await expect(readFile(join(repo, "edited"))).rejects.toThrow("ENOENT");
  });
});

describe("fakeRunner Stop hooks", () => {
  it("fires Stop once with stop_hook_active false when nothing blocks", async () => {
    const run = fakeRunner({ toolCalls: [] });
    const result = await run(request(command("Stop", "cat > stop.json")));
    const payload = JSON.parse(await readFile(join(repo, "stop.json"), "utf8"));
    expect(payload).toMatchObject({ hook_event_name: "Stop", stop_hook_active: false });
    expect(result.hooks.filter((h) => h.event === "Stop")).toHaveLength(1);
  });

  it("continues after a Stop block: runs afterStopBlock calls, then fires Stop again as active", async () => {
    const gate = `test -f handoff.md || { echo "write handoff.md" >&2; exit 2; }`;
    const run = fakeRunner({
      afterStopBlock: ({ reason }) => [
        { name: "Write", input: { file_path: join(repo, "handoff.md"), content: reason } },
      ],
    });
    const result = await run(request(command("Stop", gate)));
    const stops = result.hooks.filter((h) => h.event === "Stop");
    expect(stops.map((h) => h.exitCode)).toEqual([2, 0]);
    expect(stops[0]?.stderr).toBe("write handoff.md\n");
    expect(result.toolCalls.map((c) => c.name)).toEqual(["Write"]);
    expect(result.toolResults[0]?.isError).toBe(false);
    expect(await readFile(join(repo, "handoff.md"), "utf8")).toBe("write handoff.md\n");
  });

  it("does not continue a second time when the agent ignores the block", async () => {
    const run = fakeRunner({ toolCalls: [] });
    const result = await run(request(command("Stop", "exit 2")));
    expect(result.hooks.filter((h) => h.event === "Stop").map((h) => h.exitCode)).toEqual([2, 2]);
    expect(result.toolCalls).toEqual([]);
  });

  it("refuses a Write outside the run's directories", async () => {
    const run = fakeRunner({
      toolCalls: [{ name: "Write", input: { file_path: "/tmp/elsewhere.md", content: "x" } }],
    });
    const result = await run(request());
    expect(result.toolResults[0]).toMatchObject({ isError: true });
    expect(result.toolResults[0]?.content).toContain("outside the run's directories");
  });
});

describe("fakeRunner results", () => {
  it("skips hooks when the script says so", async () => {
    const run = fakeRunner({ skipHooks: true, toolCalls: [{ name: "Bash", input: {} }] });
    const result = await run(request(command("PostToolUse", "touch ran")));
    expect(result.hooks).toEqual([]);
    await expect(readFile(join(repo, "ran"))).rejects.toThrow("ENOENT");
  });

  it("reports invalid settings without running hooks or writing evidence", async () => {
    const calls: AgentRunRequest[] = [];
    const run = fakeRunner({}, calls);
    const result = await run(request({ hooks: { PostToolUse: "touch ran" } }));
    expect(result.outcome).toBe("invalid-settings");
    expect(result.stderr).toContain("hooks.PostToolUse");
    expect(result.streamPath).toBeNull();
    expect(calls).toHaveLength(1);
  });

  it("writes the stream and a RunSummary ledger line", async () => {
    const run = fakeRunner({
      costUsd: 0.004,
      toolCalls: [{ name: "Read", input: { file_path: "a" } }],
    });
    const result = await run(request());
    const stream = await readFile(result.streamPath ?? "", "utf8");
    expect(stream).toContain('"subtype":"init"');
    const ledger = JSON.parse((await readFile(result.ledgerPath ?? "", "utf8")).trim());
    expect(ledger).toMatchObject({
      event: "RunSummary",
      run_id: result.runId,
      cost_usd: 0.004,
      models: ["claude-haiku-5-5"],
      tool_calls: [{ tool_name: "Read", model: "claude-haiku-5-5" }],
    });
  });

  it("chooses a script per request and honours an outcome override", async () => {
    const run = fakeRunner((req) => ({
      outcome: req.purpose === "hooks-check" ? "budget-exceeded" : "success",
    }));
    expect((await run(request())).outcome).toBe("budget-exceeded");
  });
});

describe("hosts", () => {
  it("fakeHost reports available and governs the model", async () => {
    const host = fakeHost({});
    expect(await host.availability()).toEqual({ available: true, version: "fake", reason: null });
    await expect(async () => host.run({ ...request(), model: "opus" })).rejects.toThrow(
      PolicyRefusal,
    );
  });

  it("unavailableHost reports why and refuses to run", async () => {
    const host = unavailableHost("no claude here");
    expect(await host.availability()).toEqual({
      available: false,
      version: null,
      reason: "no claude here",
    });
    await expect(host.run(request())).rejects.toThrow("unavailable");
  });

  it("neither host runs a plugin eval unless the test scripts one", async () => {
    const evalRequest: PluginEvalRequest = {
      taskType: "harness-check",
      pluginDir: join(repo, ".work/skills-eval/plugin"),
      resultPath: join(repo, ".work/skills-eval/result.json"),
      cwd: join(repo, ".work/skills-eval"),
      runs: 1,
      maxCostUsd: 0.5,
      model: "haiku",
      timeoutMs: 60_000,
    };
    await expect(fakeHost({}).pluginEval(evalRequest)).rejects.toThrow("without a scripted eval");
    await expect(unavailableHost().pluginEval(evalRequest)).rejects.toThrow("unavailable");
    const seen: PluginEvalRequest[] = [];
    const scripted = fakeHost({}, [], async (req) => {
      seen.push(req);
      return { argv: [], exitCode: 0, stderr: "", timedOut: false };
    });
    await scripted.pluginEval(evalRequest);
    await expect(async () =>
      scripted.pluginEval({ ...evalRequest, model: "opus" }),
    ).rejects.toThrow(PolicyRefusal);
    expect(seen).toEqual([evalRequest]);
  });
});
