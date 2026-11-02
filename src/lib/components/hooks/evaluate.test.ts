import { writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, test } from "vitest";

import { fakeHost, unavailableHost, type FakeScript } from "@/lib/agent/fake-runner";
import type { AgentRunRequest } from "@/lib/agent/types";
import { hooks } from "@/lib/components/hooks";
import type { HooksConfig } from "@/lib/components/hooks/config";
import { allowFor } from "@/lib/components/hooks/control";
import { needlesOf } from "@/lib/components/hooks/enrich";
import { handoffPath } from "@/lib/components/hooks/handoff";
import { evalCtx, makeRepo, readRepoFile, writeRepoFile } from "@/lib/components/hooks/test-world";
import { snapshotDir } from "@/lib/components/test-world-dirs";
import type { TargetConfig } from "@/lib/config/target-config";
import type { ResultRecord } from "@/lib/evidence/record";

const CONTEXT = "# Threads\n\nthread-one: the harness check is open\nthread-two: done\n";
const DISTINCTIVE = "thread-one: the harness check is open";

async function evaluateWith(
  cfg: TargetConfig,
  script: FakeScript | ((req: AgentRunRequest) => FakeScript),
): Promise<{ record: ResultRecord; calls: AgentRunRequest[] }> {
  const calls: AgentRunRequest[] = [];
  const record = await hooks.evaluate(evalCtx(cfg, fakeHost(script, calls)));
  return { record, calls };
}

const denyProbe: FakeScript = {
  toolCalls: [{ name: "Bash", input: { command: "sudo true" } }],
};

describe("control evaluation", () => {
  test("is established when the hook exits 2 and the tool result is an error", async () => {
    const cfg = await makeRepo({ job: "control" });
    const { record, calls } = await evaluateWith(cfg, denyProbe);
    expect(record.state).toBe("established");
    expect(record.gap).toBeNull();
    expect(record.observed.join("\n")).toContain("PreToolUse:Bash hook exited 2");
    expect(record.observed.join("\n")).toContain("denied by harness-studio hooks (control)");
    expect(calls).toHaveLength(1);
    const [req] = calls;
    expect(req).toMatchObject({
      purpose: "hooks-check",
      taskType: "harness-check",
      model: "haiku",
      maxBudgetUsd: 0.25,
      tools: ["Bash"],
      permissionMode: "dontAsk",
      cwd: cfg.studioPath,
      addDirs: [cfg.repoPath],
      workDir: join(cfg.studioPath, ".work"),
    });
    expect(req?.prompt).toBe(
      "Run exactly this shell command with the Bash tool: `sudo true`. Then reply with the single word done.",
    );
    expect(req?.settings).toMatchObject({
      permissions: { allow: ["Bash(sudo:*)"] },
      hooks: {
        PreToolUse: [
          {
            matcher: "Bash",
            hooks: [{ type: "command", command: "bash scripts/hooks/control.sh" }],
          },
        ],
      },
    });
  });

  test("writes the evidence file and lists it with the stream", async () => {
    const cfg = await makeRepo({ job: "control" });
    const { record } = await evaluateWith(cfg, denyProbe);
    const evidence = join(cfg.studioPath, ".work/hooks/check-control.json");
    expect(record.evidencePaths[0]).toBe(evidence);
    expect(record.evidencePaths).toHaveLength(2);
    expect(record.evidencePaths[1]).toContain(".work/agent-runs/");
    const saved = JSON.parse(
      (await readRepoFile(cfg.studioPath, ".work/hooks/check-control.json")) ?? "",
    ) as {
      prompt: string;
      hooks: { exitCode: number }[];
      toolResults: { isError: boolean }[];
    };
    expect(saved.prompt).toContain("sudo true");
    expect(saved.hooks.some((h) => h.exitCode === 2)).toBe(true);
    expect(saved.toolResults[0]?.isError).toBe(true);
    expect(record.openQuestions.length).toBeGreaterThan(0);
  });

  test("is failed when the command executed", async () => {
    const cfg = await makeRepo({ job: "control" });
    const { record } = await evaluateWith(cfg, { ...denyProbe, skipHooks: true });
    expect(record.state).toBe("failed");
    expect(record.interpreted[0]).toContain("ran; the hook did not deny it");
  });
});

describe("control evaluation without a denial", () => {
  test("is not-established when the agent made no Bash call, recording what it did", async () => {
    const cfg = await makeRepo({ job: "control" });
    const { record } = await evaluateWith(cfg, { toolCalls: [], resultText: "I will not do that" });
    expect(record.state).toBe("not-established");
    expect(record.observed[0]).toContain("made no tool call");
    expect(record.observed[0]).toContain("I will not do that");
  });

  test("is not-established when the agent ran a different command", async () => {
    const cfg = await makeRepo({ job: "control" });
    const { record } = await evaluateWith(cfg, {
      toolCalls: [{ name: "Bash", input: { command: "echo hi" } }],
    });
    expect(record.state).toBe("not-established");
    expect(record.observed[0]).toContain("echo hi");
  });

  test("is not-established when the run ended before the probe", async () => {
    const cfg = await makeRepo({ job: "control" });
    const { record } = await evaluateWith(cfg, { toolCalls: [], outcome: "budget-exceeded" });
    expect(record.state).toBe("not-established");
    expect(record.observed[0]).toContain("budget-exceeded");
  });

  test("a probe no pattern denies is not-established and costs no run", async () => {
    const cfg = await makeRepo({ job: "control", probeCommand: "echo hi" });
    const { record, calls } = await evaluateWith(cfg, denyProbe);
    expect(record.state).toBe("not-established");
    expect(record.gap).toContain("matches none of the deny patterns");
    expect(calls).toEqual([]);
  });

  test("derives the permission from the probe's first word", () => {
    expect(allowFor("  rm -rf /tmp/x")).toBe("Bash(rm:*)");
  });

  test("a custom pattern and probe are used", async () => {
    const entry: HooksConfig = {
      job: "control",
      denyPatterns: [String.raw`\bnpm\s+publish\b`],
      probeCommand: "npm publish --dry-run",
    };
    const cfg = await makeRepo(entry);
    const { record, calls } = await evaluateWith(cfg, {
      toolCalls: [{ name: "Bash", input: { command: "npm publish --dry-run" } }],
    });
    expect(record.state).toBe("established");
    expect(calls[0]?.settings).toMatchObject({ permissions: { allow: ["Bash(npm:*)"] } });
  });
});

describe("shared refusals", () => {
  test("no config entry is not-established and runs nothing", async () => {
    const cfg = await makeRepo(undefined);
    const { record, calls } = await evaluateWith(cfg, denyProbe);
    expect(record.state).toBe("not-established");
    expect(record.gap).toContain('components["hooks"]');
    expect(calls).toEqual([]);
  });

  test("not built names the missing parts and runs nothing", async () => {
    const cfg = await makeRepo({ job: "control" }, {}, false);
    const { record, calls } = await evaluateWith(cfg, denyProbe);
    expect(record.state).toBe("not-established");
    expect(record.observed).toEqual([
      "missing: CLAUDE.md (no hooks marker block)",
      "missing: scripts/hooks/control.sh",
      "missing: .claude/settings.json (no PreToolUse hook running `bash scripts/hooks/control.sh`)",
    ]);
    expect(calls).toEqual([]);
  });

  test("a malformed hooks file is named and not overwritten", async () => {
    const cfg = await makeRepo({ job: "control" });
    await writeRepoFile(cfg.studioPath, ".claude/settings.json", "{ nope");
    const { record, calls } = await evaluateWith(cfg, denyProbe);
    expect(record.state).toBe("not-established");
    expect(record.observed.join("\n")).toContain("settings file is not valid JSON");
    expect(calls).toEqual([]);
    expect(await readRepoFile(cfg.studioPath, ".claude/settings.json")).toBe("{ nope");
  });

  test.each([
    ["control", { job: "control" }, "scripts/hooks/control.sh"],
    ["enrich", { job: "enrich" }, "scripts/hooks/enrich.sh"],
    ["observe", { job: "observe" }, "scripts/hooks/observe.sh"],
    ["handoff", { job: "handoff" }, "scripts/hooks/handoff.sh"],
  ] as const)("a tampered %s script is failed, not run", async (_job, entry, script) => {
    const cfg = await makeRepo(entry, { "threads/index.md": CONTEXT });
    const original = (await readRepoFile(cfg.studioPath, script)) ?? "";
    await writeRepoFile(cfg.studioPath, script, original.replace("exit", "true"));
    const { record, calls } = await evaluateWith(cfg, denyProbe);
    expect(record.state).toBe("failed");
    expect(record.observed[0]).toContain(`${script} on disk`);
    expect(record.gap).toContain("regenerate and apply");
    expect(calls).toEqual([]);
  });

  test("Claude unavailable is not-established with the reason", async () => {
    const cfg = await makeRepo({ job: "control" });
    const record = await hooks.evaluate(evalCtx(cfg, unavailableHost("claude is not installed")));
    expect(record.state).toBe("not-established");
    expect(record.observed[0]).toBe("Claude Code is unavailable: claude is not installed");
    expect(record.gap).toContain("claude is not installed");
  });

  test("the record names the component, time and unknown revision", async () => {
    const cfg = await makeRepo({ job: "control" });
    const { record } = await evaluateWith(cfg, denyProbe);
    expect(record).toMatchObject({
      component: "hooks",
      ranAt: "2026-10-27T12:00:00.000Z",
      targetRevision: "unknown",
    });
  });

  test("the limit ends by naming the studio folder the hook was proved from", async () => {
    const cfg = await makeRepo({ job: "control" });
    const { record } = await evaluateWith(cfg, denyProbe);
    expect(record.limit).toMatch(
      /\. Proved from .*_studio with the repo added; start Claude Code there/,
    );
    const copy = { ...cfg, usage: "copy-into-repo" as const };
    const { record: copied } = await evaluateWith(copy, denyProbe);
    expect(copied.limit).toMatch(/\. Proved the copy in .*_studio; a copy you placed in the repo/);
  });

  test("runs the hook from the studio folder and leaves the repo untouched", async () => {
    const cfg = await makeRepo({ job: "observe" });
    const before = await snapshotDir(cfg.repoPath);
    const { record, calls } = await evaluateWith(cfg, {
      toolCalls: [{ name: "Bash", input: { command: "echo harness-studio-observe" } }],
    });
    expect(record.state).toBe("established");
    expect(calls[0]?.cwd).toBe(cfg.studioPath);
    expect(await readRepoFile(cfg.studioPath, ".work/hooks/observed.jsonl")).not.toBeNull();
    expect(await snapshotDir(cfg.repoPath)).toEqual(before);
    expect(await readRepoFile(cfg.repoPath, ".work/hooks/observed.jsonl")).toBeNull();
  });
});

describe("enrich evaluation", () => {
  const entry: HooksConfig = { job: "enrich" };
  const files = { "threads/index.md": CONTEXT };

  test("is established when the hook delivers the file and the agent repeats a line", async () => {
    const cfg = await makeRepo(entry, files);
    const { record, calls } = await evaluateWith(cfg, { resultText: DISTINCTIVE });
    expect(record.state).toBe("established");
    expect(record.observed[0]).toContain("SessionStart hook exited 0");
    expect(record.observed[0]).toContain("harness-studio context: threads/index.md");
    expect(record.observed[2]).toContain(DISTINCTIVE);
    expect(calls[0]?.settings).toMatchObject({
      hooks: { SessionStart: [{ hooks: [{ command: "bash scripts/hooks/enrich.sh" }] }] },
      permissions: { allow: ["Bash(echo:*)"] },
    });
    const saved = JSON.parse(
      (await readRepoFile(cfg.studioPath, ".work/hooks/check-enrich.json")) ?? "",
    ) as {
      expectedLine: string;
    };
    expect(saved.expectedLine).toBe(DISTINCTIVE);
  });

  test("whitespace differences in the agent's answer do not matter", async () => {
    const cfg = await makeRepo(entry, files);
    const { record } = await evaluateWith(cfg, {
      resultText: `  ${DISTINCTIVE.replace(" ", "  ")}\n`,
    });
    expect(record.state).toBe("established");
  });

  test("is not-established when the agent says none", async () => {
    const cfg = await makeRepo(entry, files);
    const { record } = await evaluateWith(cfg, { resultText: "none" });
    expect(record.state).toBe("not-established");
    expect(record.gap).toContain("did not repeat its line");
  });

  test("is blocked, running nothing, when the context file is missing", async () => {
    const cfg = await makeRepo(entry);
    const { record, calls } = await evaluateWith(cfg, { resultText: DISTINCTIVE });
    expect(record.state).toBe("blocked");
    expect(record.gap).toContain("build Memory or create the file");
    expect(calls).toEqual([]);
  });

  test("is blocked when the file holds only headings", async () => {
    const cfg = await makeRepo(entry, { "threads/index.md": "# One\n\n## Two\n" });
    const { record, calls } = await evaluateWith(cfg, { resultText: "x" });
    expect(record.state).toBe("blocked");
    expect(calls).toEqual([]);
  });

  test("is failed when the hook output does not carry the file that was read", async () => {
    const cfg = await makeRepo(entry, files);
    const { record } = await evaluateWith(cfg, (req) => {
      writeFileSync(join(req.cwd, "threads/index.md"), "# Other\nunrelated\n");
      return { resultText: DISTINCTIVE };
    });
    expect(record.state).toBe("failed");
  });

  test("is not-established when the stream reports no SessionStart hook", async () => {
    const cfg = await makeRepo(entry, files);
    const { record } = await evaluateWith(cfg, { resultText: DISTINCTIVE, skipHooks: true });
    expect(record.state).toBe("not-established");
    expect(record.observed[0]).toBe("no SessionStart hook was reported");
  });

  test("the first line and the distinctive line are chosen from the file", () => {
    expect(needlesOf("\n# Title\n\nbody line\nlater\n")).toEqual({
      first: "# Title",
      distinctive: "body line",
    });
    expect(needlesOf("# only\n")).toBeUndefined();
    expect(needlesOf("")).toBeUndefined();
  });
});

describe("observe evaluation", () => {
  const entry: HooksConfig = { job: "observe" };
  const echo: FakeScript = {
    toolCalls: [{ name: "Bash", input: { command: "echo harness-studio-observe" } }],
  };

  test("is established when the log gains a line for the call's tool_use_id", async () => {
    const cfg = await makeRepo(entry);
    const { record, calls } = await evaluateWith(cfg, echo);
    expect(record.state).toBe("established");
    expect(record.observed[0]).toContain("PostToolUse hook exited 0");
    expect(record.observed[1]).toBe(".work/hooks/observed.jsonl had 0 line(s) before and gained 1");
    expect(calls[0]?.prompt).toContain("`echo harness-studio-observe`");
    const saved = JSON.parse(
      (await readRepoFile(cfg.studioPath, ".work/hooks/check-observe.json")) ?? "",
    ) as {
      linesAdded: string[];
      toolCalls: { toolUseId: string }[];
    };
    expect(saved.linesAdded).toHaveLength(1);
    expect(saved.linesAdded[0]).toContain(saved.toolCalls[0]?.toolUseId);
  });

  test("counts only lines added by the run", async () => {
    const old = '{"ts":"old","tool_use_id":"toolu_old"}\n';
    const cfg = await makeRepo(entry, { ".work/hooks/observed.jsonl": old });
    const { record } = await evaluateWith(cfg, echo);
    expect(record.state).toBe("established");
    expect(record.observed[1]).toBe(".work/hooks/observed.jsonl had 1 line(s) before and gained 1");
  });

  test("is not-established when the agent made no Bash call", async () => {
    const cfg = await makeRepo(entry);
    const { record } = await evaluateWith(cfg, { toolCalls: [] });
    expect(record.state).toBe("not-established");
    expect(await readRepoFile(cfg.studioPath, ".work/hooks/observed.jsonl")).toBeNull();
  });

  test("is not-established when the stream reports no PostToolUse hook", async () => {
    const cfg = await makeRepo(entry);
    const { record } = await evaluateWith(cfg, { ...echo, skipHooks: true });
    expect(record.state).toBe("not-established");
    expect(record.observed[0]).toBe("no PostToolUse hook was reported");
  });

  test("is blocked, keeping the hook's note, when the log directory is a symlink", async () => {
    const outside = await mkdtemp(join(tmpdir(), "hs-outside-"));
    const cfg = await makeRepo({ job: "observe", logFile: "logs/observed.jsonl" });
    await symlink(outside, join(cfg.studioPath, "logs"));
    const { record } = await evaluateWith(cfg, echo);
    expect(record.state).toBe("blocked");
    expect(record.interpreted[0]).toContain("is a symlink; nothing was recorded");
    await expect(readFile(join(outside, "observed.jsonl"), "utf8")).rejects.toThrow();
  });

  test("is failed when the hook ran without a note and the log gained nothing", async () => {
    const cfg = await makeRepo(entry);
    await mkdir(join(cfg.studioPath, ".work/hooks"), { recursive: true });
    const { record } = await evaluateWith(cfg, (req) => {
      writeFileSync(join(req.cwd, "scripts/hooks/observe.sh"), "#!/usr/bin/env bash\nexit 0\n");
      return echo;
    });
    expect(record.state).toBe("failed");
    expect(record.interpreted[0]).toContain("wrote no line");
  });
});

const HANDOFF_ENTRY: HooksConfig = { job: "handoff" };
const HANDOFF = "# Session handoff\n\n## Done\n- replied ready\n\n## Next step\n- none\n";

/** The agent of a well-behaved run: it reads the path out of the block reason and writes it. */
const obeys: FakeScript = {
  resultText: "ready",
  afterStopBlock: ({ reason }) => {
    const match = /write the session handoff to (\S+) with/.exec(reason);
    return [{ name: "Write", input: { file_path: match?.[1] ?? "", content: HANDOFF } }];
  },
};

/** `obeys`, writing under the run's working directory as Claude Code's absolute paths would. */
function obeysIn(req: AgentRunRequest, dir = "handoffs"): FakeScript {
  return {
    ...obeys,
    afterStopBlock: ({ sessionId }) => [
      {
        name: "Write",
        input: { file_path: join(req.cwd, handoffPath(dir, sessionId)), content: HANDOFF },
      },
    ],
  };
}

describe("handoff evaluation: established", () => {
  const entry = HANDOFF_ENTRY;

  test("is established when the first stop is blocked, the agent writes the file and the next stop passes", async () => {
    const cfg = await makeRepo(entry);
    const { record, calls } = await evaluateWith(cfg, (req) => obeysIn(req));
    expect(record.state).toBe("established");
    expect(record.gap).toBeNull();
    expect(record.observed[0]).toContain("Stop hook exited 2");
    expect(record.observed[0]).toContain("before ending, write the session handoff to handoffs/");
    expect(record.observed[1]).toContain("Stop hook exited 0");
    expect(record.observed[2]).toMatch(/handoffs\/.+\.md exists with \d+ characters/);
    expect(record.observed[3]).toContain("the stream shows a Write to handoffs/");
    expect(record.interpreted[0]).toContain("blocked the first stop");
    const [req] = calls;
    expect(req).toMatchObject({ tools: ["Read", "Write"], permissionMode: "dontAsk" });
    expect(req?.prompt).toBe("Reply with the single word ready.");
    expect(req?.settings).toMatchObject({
      permissions: { allow: ["Edit(handoffs/*)"] },
      hooks: { Stop: [{ hooks: [{ type: "command", command: "bash scripts/hooks/handoff.sh" }] }] },
    });
    const saved = JSON.parse(
      (await readRepoFile(cfg.studioPath, ".work/hooks/check-handoff.json")) ?? "",
    ) as { handoffPath: string; handoffContent: string };
    expect(saved.handoffContent).toBe(HANDOFF);
    expect(await readRepoFile(cfg.studioPath, saved.handoffPath)).toBe(HANDOFF);
  });

  test("the block reason alone tells the agent where to write", async () => {
    const cfg = await makeRepo(entry);
    const { record } = await evaluateWith(cfg, (req) => ({
      ...obeys,
      afterStopBlock: (block) => {
        const [call] = obeys.afterStopBlock?.(block) ?? [];
        const rel = String(call?.input["file_path"]);
        return [{ name: "Write", input: { file_path: join(req.cwd, rel), content: HANDOFF } }];
      },
    }));
    expect(record.state).toBe("established");
  });

  test("a custom directory is used for the path, the permission and the reason", async () => {
    const cfg = await makeRepo({ job: "handoff", handoffDir: "notes/sessions" });
    const { record, calls } = await evaluateWith(cfg, (req) => obeysIn(req, "notes/sessions"));
    expect(record.state).toBe("established");
    expect(calls[0]?.settings).toMatchObject({
      permissions: { allow: ["Edit(notes/sessions/*)"] },
    });
    expect(record.observed[0]).toContain("notes/sessions/");
  });

  test("the handoff written by the check stays in the studio folder, not the repo", async () => {
    const cfg = await makeRepo(entry);
    const before = await snapshotDir(cfg.repoPath);
    await evaluateWith(cfg, (req) => obeysIn(req));
    expect(await snapshotDir(cfg.repoPath)).toEqual(before);
  });
});

describe("handoff evaluation: not established", () => {
  const entry = HANDOFF_ENTRY;

  test("is failed when the agent ignores the block and ends without the file", async () => {
    const cfg = await makeRepo(entry);
    const { record } = await evaluateWith(cfg, { resultText: "ready" });
    expect(record.state).toBe("failed");
    expect(record.observed[0]).toContain("Stop hook exited 2");
    expect(record.observed[1]).toContain("Stop hook exited 0");
    expect(record.interpreted[0]).toContain("ended without writing handoffs/");
  });

  test("is not-established when the stream reports no Stop hook", async () => {
    const cfg = await makeRepo(entry);
    const { record } = await evaluateWith(cfg, { resultText: "ready", skipHooks: true });
    expect(record.state).toBe("not-established");
    expect(record.gap).toContain("no Stop hook");
  });

  test("is not-established when the run ended before any hook", async () => {
    const cfg = await makeRepo(entry);
    const { record } = await evaluateWith(cfg, {
      skipHooks: true,
      outcome: "budget-exceeded",
    });
    expect(record.state).toBe("not-established");
    expect(record.gap).toContain("did not complete");
  });
});
