import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

import { createAgentHost, DEFAULT_POLICY, type AgentHost } from "@/lib/agent/policy";
import { fakeHost, noPluginEval, unavailableHost } from "@/lib/agent/fake-runner";
import type { AgentRunRequest } from "@/lib/agent/types";
import { telemetry } from "@/lib/components/telemetry";
import { wantedHooks } from "@/lib/components/telemetry/generate";
import {
  build,
  cfgFor,
  evalCtx,
  newRepo,
  put,
  SETTINGS,
  slurp,
  withRunner,
} from "@/lib/components/telemetry/test-world";
import { snapshotDir } from "@/lib/components/test-world-dirs";
import type { ResultRecord } from "@/lib/evidence/record";
import { mergeHooks } from "@/lib/generation/hooks-file";

const TWO_ECHOES = {
  toolCalls: [
    { name: "Bash", input: { command: "echo telemetry-one" }, output: "telemetry-one" },
    { name: "Bash", input: { command: "echo telemetry-two" }, output: "telemetry-two" },
  ],
  resultText: "done",
};

async function built(entry = SETTINGS) {
  const repo = await newRepo();
  const cfg = cfgFor(repo, entry);
  await build(repo, cfg);
  return { repo, studio: cfg.studioPath, cfg };
}

function ids(record: ResultRecord): string[] {
  return [...new Set(record.observed.join("\n").match(/toolu_[a-z0-9]+/g) ?? [])];
}

async function checkJson(studio: string): Promise<Record<string, unknown>> {
  return JSON.parse((await slurp(studio, ".work/telemetry/check.json")) ?? "null");
}

describe("evaluate: not observed", () => {
  test("not built: names the missing parts and runs nothing", async () => {
    const repo = await newRepo();
    const calls: AgentRunRequest[] = [];
    const record = await telemetry.evaluate(
      evalCtx(repo, cfgFor(repo, SETTINGS), fakeHost(TWO_ECHOES, calls)),
    );
    expect(record.state).toBe("not-established");
    expect(record.gap).toContain("component not built");
    expect(record.observed).toContain("missing: scripts/hooks/ledger-append.sh");
    expect(calls).toHaveLength(0);
    expect(record.component).toBe("telemetry");
  });

  test("no config entry: not-established with an example", async () => {
    const repo = await newRepo();
    const record = await telemetry.evaluate(evalCtx(repo, cfgFor(repo, undefined)));
    expect(record.state).toBe("not-established");
    expect(record.gap).toContain("component not built");
  });

  test("a config removed after building: not-established naming the config", async () => {
    const { repo } = await built();
    const record = await telemetry.evaluate(evalCtx(repo, cfgFor(repo, undefined)));
    expect(record.state).toBe("not-established");
    expect(record.gap).toContain('components["telemetry"]');
  });

  test("a missing hook is named and nothing runs", async () => {
    const { repo, studio, cfg } = await built();
    const settings = JSON.parse((await slurp(studio, ".claude/settings.json")) ?? "{}");
    delete settings.hooks.Stop;
    await put(studio, { ".claude/settings.json": JSON.stringify(settings) });
    const record = await telemetry.evaluate(evalCtx(repo, cfg, fakeHost(TWO_ECHOES)));
    expect(record.state).toBe("not-established");
    expect(record.gap).toContain("no bash scripts/hooks/ledger-append.sh hook for Stop");
  });

  test("Claude unavailable: not-established, after the deterministic redaction probe", async () => {
    const { repo, studio, cfg } = await built();
    const record = await telemetry.evaluate(evalCtx(repo, cfg, unavailableHost("no claude here")));
    expect(record.state).toBe("not-established");
    expect(record.gap).toContain("Claude Code is unavailable: no claude here");
    expect(record.observed.join("\n")).toContain("[redacted]");
    expect(await slurp(studio, ".work/telemetry/check.json")).toBeNull();
  });

  test("events without PostToolUse cannot be covered", async () => {
    const { repo, cfg } = await built({ ...SETTINGS, events: ["Stop"] });
    const calls: AgentRunRequest[] = [];
    const record = await telemetry.evaluate(evalCtx(repo, cfg, fakeHost(TWO_ECHOES, calls)));
    expect(record.state).toBe("not-established");
    expect(record.gap).toContain("add PostToolUse to events");
    expect(calls).toHaveLength(0);
  });

  test("a run that ends over budget is not compared", async () => {
    const { repo, cfg } = await built();
    const host = fakeHost({ ...TWO_ECHOES, outcome: "budget-exceeded" });
    const record = await telemetry.evaluate(evalCtx(repo, cfg, host));
    expect(record.state).toBe("not-established");
    expect(record.gap).toContain("the run ended budget-exceeded");
  });

  test("an agent that makes no tool call leaves nothing to cover", async () => {
    const { repo, cfg } = await built();
    const record = await telemetry.evaluate(evalCtx(repo, cfg, fakeHost({ resultText: "done" })));
    expect(record.state).toBe("not-established");
    expect(record.gap).toContain("made no tool call");
  });

  test("a refused or failed start is reported, not thrown", async () => {
    const { repo, cfg } = await built();
    const host = createAgentHost(
      async () => {
        throw new Error("model fable is outside the band");
      },
      async () => ({ available: true, version: "fake", reason: null }),
      DEFAULT_POLICY,
      noPluginEval(),
    );
    const record = await telemetry.evaluate(evalCtx(repo, cfg, host));
    expect(record.state).toBe("not-established");
    expect(record.gap).toContain("the agent run did not start: model fable is outside the band");
  });
});

describe("evaluate: failed and blocked before the agent", () => {
  test.each([
    ["scripts/hooks/ledger-append.sh", "\necho tampered\n"],
    ["scripts/decision.sh", "\necho tampered\n"],
  ])("failed when %s differs from plan; nothing is run", async (path, extra) => {
    const { repo, studio, cfg } = await built();
    await put(studio, { [path]: `${await slurp(studio, path)}${extra}` });
    const calls: AgentRunRequest[] = [];
    const record = await telemetry.evaluate(evalCtx(repo, cfg, fakeHost(TWO_ECHOES, calls)));
    expect(record.state).toBe("failed");
    expect(record.gap).toContain(path);
    expect(record.observed[0]).toContain("differs from what plan generates now");
    expect(calls).toHaveLength(0);
    expect(await slurp(studio, ".work/telemetry/redaction-probe.jsonl")).toBeNull();
  });

  test("failed when the config changed after the script was applied", async () => {
    const { repo } = await built();
    const changed = cfgFor(repo, { ...SETTINGS, redactPatterns: ["different"] });
    const record = await telemetry.evaluate(evalCtx(repo, changed, fakeHost(TWO_ECHOES)));
    expect(record.state).toBe("failed");
    expect(record.gap).toContain("scripts/hooks/ledger-append.sh");
  });

  test("failed when the writer leaves a secret in the probe line", async () => {
    const { repo, studio, cfg } = await built();
    const ctx = evalCtx(repo, cfg, fakeHost(TWO_ECHOES));
    const leaking = withRunner(ctx, async () => {
      await put(studio, { ".work/telemetry/redaction-probe.jsonl": '{"x":"Bearer abc123"}\n' });
      return { code: 0, stdout: "", stderr: "" };
    });
    const record = await telemetry.evaluate(leaking);
    expect(record.state).toBe("failed");
    expect(record.gap).toContain("does not mask the sample secrets");
  });

  test("failed when the probe line has no mask at all", async () => {
    const { repo, studio, cfg } = await built();
    const bare = withRunner(evalCtx(repo, cfg, fakeHost(TWO_ECHOES)), async () => {
      await put(studio, { ".work/telemetry/redaction-probe.jsonl": '{"x":"nothing"}\n' });
      return { code: 0, stdout: "", stderr: "" };
    });
    expect((await telemetry.evaluate(bare)).state).toBe("failed");
  });

  test("blocked, with the writer's stderr, when it cannot run", async () => {
    const { repo, cfg } = await built();
    const broken = withRunner(evalCtx(repo, cfg, fakeHost(TWO_ECHOES)), async () => ({
      code: 127,
      stdout: "",
      stderr: "bash: not found",
    }));
    const record = await telemetry.evaluate(broken);
    expect(record.state).toBe("blocked");
    expect(record.observed.join("\n")).toContain("exited 127");
    expect(record.observed.join("\n")).toContain("bash: not found");
  });

  test("blocked when the writer exits 0 but writes nothing (a symlinked probe path)", async () => {
    const { repo, cfg } = await built();
    const quiet = withRunner(evalCtx(repo, cfg, fakeHost(TWO_ECHOES)), async () => ({
      code: 0,
      stdout: "",
      stderr: "telemetry: refusing to write through symlink",
    }));
    const record = await telemetry.evaluate(quiet);
    expect(record.state).toBe("blocked");
    expect(record.observed.join("\n")).toContain("refusing to write through symlink");
  });
});

describe("evaluate: agent run", () => {
  test("established: every tool_use id has Pre and Post lines and a RunSummary names the model", async () => {
    const { repo, studio, cfg } = await built();
    const calls: AgentRunRequest[] = [];
    const record = await telemetry.evaluate(evalCtx(repo, cfg, fakeHost(TWO_ECHOES, calls)));
    expect(record.gap).toBeNull();
    expect(record.state).toBe("established");
    expect(record.ranAt).toBe("2026-10-27T12:00:00.000Z");

    const check = await checkJson(studio);
    const toolIds = check["toolUseIds"] as string[];
    expect(toolIds).toHaveLength(2);
    expect(check).toMatchObject({
      missingPostToolUse: [],
      preToolUseLines: 2,
      postToolUseLines: 2,
      ledgerLinesBefore: 0,
    });
    expect(check["redactionSample"]).toContain("[redacted]");
    expect(String(check["redactionSample"])).not.toContain("hunter2");
    expect(check["streamPath"]).toMatch(/\.work\/agent-runs\/.+\.jsonl$/);
    expect(record.observed.join("\n")).toContain("stream ");

    const ledger = (await slurp(studio, ".work/telemetry/ledger.jsonl")) ?? "";
    for (const id of toolIds) {
      expect(ledger).toContain(`"event":"PostToolUse"`);
      expect(ledger).toContain(id);
    }
    expect(record.evidencePaths.map((p) => p.replace(studio, ""))).toEqual(
      expect.arrayContaining([
        expect.stringContaining("redaction-probe.jsonl"),
        expect.stringContaining("check.new-lines.jsonl"),
        expect.stringContaining("check.json"),
      ]),
    );
    expect(record.evidencePaths.every((p) => p.startsWith(join(studio, ".work")))).toBe(true);
  });

  test("passes the documented request: haiku, 0.25 USD, Bash only, exactly the generated hooks", async () => {
    const { repo, studio, cfg } = await built();
    const calls: AgentRunRequest[] = [];
    await telemetry.evaluate(evalCtx(repo, cfg, fakeHost(TWO_ECHOES, calls)));
    const [request] = calls;
    expect(request).toMatchObject({
      purpose: "telemetry-check",
      taskType: "harness-check",
      model: "haiku",
      maxBudgetUsd: 0.25,
      tools: ["Bash"],
      permissionMode: "dontAsk",
      cwd: studio,
      addDirs: [repo],
      workDir: join(studio, ".work"),
    });
    expect(request?.prompt).toContain("echo telemetry-one");
    expect(request?.prompt).toContain("echo telemetry-two");
    expect(request?.settings).toEqual({
      permissions: { allow: ["Bash(echo:*)"] },
      hooks: mergeHooks({}, wantedHooks(SETTINGS.events ?? []))["hooks"],
    });
  });
});

describe("evaluate: agent run, the answer and the blocks", () => {
  test("answers what ran, with which model, and why, from ledger lines alone", async () => {
    const { repo, cfg } = await built();
    const record = await telemetry.evaluate(evalCtx(repo, cfg, fakeHost(TWO_ECHOES)));
    const answer = record.interpreted.join("\n");
    expect(answer).toContain('ran "echo telemetry-one" with Bash');
    expect(answer).toContain('ran "echo telemetry-two" with Bash');
    expect(answer).toContain("issued by model claude-haiku-5-5");
    expect(answer).toContain("RunSummary models: claude-haiku-5-5");
    expect(answer).toContain("no decision line recorded");
    expect(answer).toContain("reasoning summary: absent");
    expect(record.interpreted.every((line) => line.startsWith("from the ledger: "))).toBe(true);
  });

  test("includes a Decision line the agent recorded during the run", async () => {
    const { repo, cfg } = await built();
    const host = fakeHost((req) => {
      execFileSync("bash", ["scripts/decision.sh", "use echo", "cheapest probe"], { cwd: req.cwd });
      return TWO_ECHOES;
    });
    const record = await telemetry.evaluate(evalCtx(repo, cfg, host));
    expect(record.state).toBe("established");
    expect(record.interpreted.join("\n")).toContain("decision: use echo; why: cheapest probe");
    expect(record.interpreted.join("\n")).not.toContain("no decision line recorded");
  });

  test("ignores ledger lines that were there before the run", async () => {
    const { repo, studio, cfg } = await built();
    await put(studio, {
      ".work/telemetry/ledger.jsonl":
        '{"event":"PostToolUse","tool_use_id":"toolu_old","tool_input":{"command":"echo old"}}\nnot json\n',
    });
    const record = await telemetry.evaluate(evalCtx(repo, cfg, fakeHost(TWO_ECHOES)));
    expect(record.state).toBe("established");
    expect(record.interpreted.join("\n")).not.toContain("echo old");
    expect(await checkJson(studio)).toMatchObject({ ledgerLinesBefore: 2 });
  });

  test("blocked, naming each id, when a PostToolUse hook is absent from the run", async () => {
    const { repo, studio, cfg } = await built();
    const inner = fakeHost(TWO_ECHOES);
    const host: AgentHost = {
      ...inner,
      run: (req, opts) => {
        const hooks = { ...(req.settings?.["hooks"] as Record<string, unknown>) };
        delete hooks["PostToolUse"];
        return inner.run({ ...req, settings: { ...req.settings, hooks } }, opts);
      },
    };
    const record = await telemetry.evaluate(evalCtx(repo, cfg, host));
    expect(record.state).toBe("blocked");
    const check = await checkJson(studio);
    const missing = check["missingPostToolUse"] as string[];
    expect(missing).toHaveLength(2);
    for (const id of missing) expect(record.gap).toContain(id);
    expect(record.gap).toContain("2 PreToolUse ledger line(s) but 0 PostToolUse");
    expect(record.gap).toContain("the stream shows 0 PostToolUse hook event(s) for 2 tool call(s)");
    for (const id of missing) expect(ids(record)).toContain(id);
    expect(record.evidencePaths.some((p) => p.endsWith("check.json"))).toBe(true);
  });
});

describe("evaluate: agent run, partial coverage", () => {
  test("blocked when only one of two calls is missing its PostToolUse line", async () => {
    const { repo, studio, cfg } = await built();
    const inner = fakeHost(TWO_ECHOES);
    const host: AgentHost = {
      ...inner,
      run: async (req, opts) => {
        const result = await inner.run(req, opts);
        const lastId = result.toolCalls[1]?.toolUseId ?? "";
        const path = join(studio, ".work/telemetry/ledger.jsonl");
        const kept = ((await slurp(studio, ".work/telemetry/ledger.jsonl")) ?? "")
          .split("\n")
          .filter((line) => !(line.includes(lastId) && line.includes('"PostToolUse"')))
          .join("\n");
        await put(studio, { [path.replace(`${studio}/`, "")]: kept });
        return result;
      },
    };
    const record = await telemetry.evaluate(evalCtx(repo, cfg, host));
    expect(record.state).toBe("blocked");
    const missing = (await checkJson(studio))["missingPostToolUse"] as string[];
    expect(missing).toHaveLength(1);
    expect(record.gap).toContain(missing[0]);
  });

  test("blocked when no RunSummary names the run", async () => {
    const { repo, studio, cfg } = await built();
    const inner = fakeHost(TWO_ECHOES);
    const host: AgentHost = {
      ...inner,
      run: async (req, opts) => {
        const result = await inner.run(req, opts);
        const text = (await slurp(studio, ".work/telemetry/ledger.jsonl")) ?? "";
        const kept = text.split("\n").filter((line) => !line.includes('"RunSummary"'));
        await put(studio, { ".work/telemetry/ledger.jsonl": kept.join("\n") });
        return result;
      },
    };
    const record = await telemetry.evaluate(evalCtx(repo, cfg, host));
    expect(record.state).toBe("blocked");
    expect(record.gap).toContain("no RunSummary ledger line for run");
  });

  test("custom events without PreToolUse skip the Pre/Post comparison", async () => {
    const { repo, cfg } = await built({ ...SETTINGS, events: ["PostToolUse"] });
    const record = await telemetry.evaluate(evalCtx(repo, cfg, fakeHost(TWO_ECHOES)));
    expect(record.state).toBe("established");
  });

  test("a redaction secret in the crafted command never reaches the evidence files", async () => {
    const { repo, studio, cfg } = await built();
    const record = await telemetry.evaluate(evalCtx(repo, cfg, fakeHost(TWO_ECHOES)));
    const probe = (await slurp(studio, ".work/telemetry/redaction-probe.jsonl")) ?? "";
    expect(probe).toContain("[redacted]");
    for (const secret of ["abc123", "hunter2"]) {
      expect(probe).not.toContain(secret);
      expect(JSON.stringify(record)).not.toContain(secret);
    }
  });

  test("runs the hooks from the studio folder and leaves the repo untouched", async () => {
    const { repo, studio, cfg } = await built();
    const before = await snapshotDir(repo);
    const record = await telemetry.evaluate(evalCtx(repo, cfg, fakeHost(TWO_ECHOES)));
    expect(record.state).toBe("established");
    expect(record.limit).toMatch(/\. Proved from .*_studio with the repo added; start Claude Code/);
    expect(await slurp(studio, ".work/telemetry/ledger.jsonl")).not.toBeNull();
    expect(await snapshotDir(repo)).toEqual(before);
  });
});
