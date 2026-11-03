import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { fakeHost, fakeRunner, noPluginEval, unavailableHost } from "@/lib/agent/fake-runner";
import {
  createAgentHost,
  DEFAULT_POLICY,
  type AgentHost,
  type ModelPolicy,
} from "@/lib/agent/policy";
import type { AgentRunRequest, AgentRunner } from "@/lib/agent/types";
import { EXAMPLE_CONFIG, type ModelRoutingConfig } from "@/lib/components/model-routing/config";
import { modelRouting } from "@/lib/components/model-routing";
import { built, cfgWith, evalCtx } from "@/lib/components/model-routing/test-world";
import { newWorldDirs, snapshotDir } from "@/lib/components/test-world-dirs";

const LEDGER = ".work/telemetry/ledger.jsonl";
const POLICY = ".work/model-policy.json";

let root: string;
let repo: string;
/** The studio folder, where the generated files, the ledger and the evidence live. */
let dir: string;

beforeEach(async () => {
  ({ root, repo, studio: dir } = await newWorldDirs("model-routing"));
  await writeFile(join(repo, "README.md"), "# Demo\n");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function run(agent: AgentHost, entry: ModelRoutingConfig = EXAMPLE_CONFIG) {
  const ctx = await evalCtx(repo, await built(cfgWith(entry, repo)), agent, entry);
  return modelRouting.evaluate(ctx);
}

/** A host over `inner` whose policy is `policy`; `after` may tamper with each finished run. */
function hostWith(
  policy: ModelPolicy,
  options: { model?: AgentRunRequest["model"]; after?: () => Promise<void> } = {},
): AgentHost {
  const base = fakeRunner({});
  const runner: AgentRunner = async (req, opts) => {
    const result = await base({ ...req, model: options.model ?? req.model }, opts);
    await options.after?.();
    return result;
  };
  return createAgentHost(
    runner,
    async () => ({ available: true, version: "fake", reason: null }),
    policy,
    noPluginEval(),
  );
}

describe("model routing evaluation", () => {
  test("established: both ledger records are within band and cheap ranks below expensive", async () => {
    const calls: AgentRunRequest[] = [];
    const record = await run(fakeHost({}, calls));
    expect(record.state).toBe("established");
    expect(record.gap).toBeNull();
    expect(calls.map((c) => [c.purpose, c.taskType, c.model])).toEqual([
      ["model-routing-cheap", "harness-check", "haiku"],
      ["model-routing-expensive", "exploit-reasoning", "sonnet"],
    ]);
    for (const call of calls) {
      expect(call).toMatchObject({
        tools: [],
        permissionMode: "dontAsk",
        maxBudgetUsd: 0.1,
        prompt: "Reply with the single word ok.",
        cwd: dir,
        addDirs: [repo],
        workDir: join(dir, ".work"),
      });
    }
    expect(record.observed).toHaveLength(2);
    expect(record.observed[0]).toContain("band haiku..haiku, picked haiku");
    expect(record.observed[1]).toContain("band sonnet..opus, picked sonnet");
    expect(record.observed[1]).toContain("claude-sonnet-5-5");
  });

  test("the evidence file holds both requests, ledger records, costs and stream paths", async () => {
    const record = await run(fakeHost({ costUsd: 0.002 }));
    const evidencePath = join(dir, ".work", "model-routing", "check.json");
    expect(record.evidencePaths).toContain(evidencePath);
    const check = JSON.parse(await readFile(evidencePath, "utf8")) as {
      state: string;
      cost_usd: number;
      runs: {
        kind: string;
        request: { task_type: string; band: unknown; picked_model: string };
        ledger_record: { run_id: string; models: string[] };
        run_id: string;
        stream_path: string;
      }[];
    };
    expect(check.state).toBe("established");
    expect(check.cost_usd).toBeCloseTo(0.004);
    expect(check.runs.map((r) => r.request)).toEqual([
      {
        task_type: "harness-check",
        band: { floor: "haiku", ceiling: "haiku" },
        picked_model: "haiku",
      },
      {
        task_type: "exploit-reasoning",
        band: { floor: "sonnet", ceiling: "opus" },
        picked_model: "sonnet",
      },
    ]);
    for (const entry of check.runs) {
      expect(entry.ledger_record.run_id).toBe(entry.run_id);
      expect(record.evidencePaths).toContain(entry.stream_path);
    }
    expect(check.runs[0]?.ledger_record.models).toEqual(["claude-haiku-5-5"]);
  });

  test("established with a note when overlapping bands put both probes on one model", async () => {
    const entry: ModelRoutingConfig = {
      ...EXAMPLE_CONFIG,
      probes: {
        cheap: { type: "file-search", prompt: "Reply ok." },
        expensive: { type: "file-search", prompt: "Reply ok." },
      },
    };
    const calls: AgentRunRequest[] = [];
    const record = await run(fakeHost({}, calls), entry);
    expect(record.state).toBe("established");
    expect(record.interpreted.join(" ")).toContain("bands overlap");
    expect(calls[0]?.prompt).toBe("Reply ok.");
  });

  test("not-established when the cheap probe used a more capable model than the expensive", async () => {
    const entry: ModelRoutingConfig = {
      ...EXAMPLE_CONFIG,
      probes: {
        cheap: { type: "exploit-reasoning", prompt: "ok" },
        expensive: { type: "harness-check", prompt: "ok" },
      },
    };
    const record = await run(fakeHost({}), entry);
    expect(record.state).toBe("not-established");
    expect(record.gap).toContain("more capable");
  });
});

describe("model routing evaluation: failures", () => {
  test("failed, quoting the record, when the ledger shows a model below the band", async () => {
    const policy: ModelPolicy = {
      ...DEFAULT_POLICY,
      tasks: DEFAULT_POLICY.tasks.map((task) =>
        task.type === "harness-check" ? { ...task, floor: "sonnet", ceiling: "sonnet" } : task,
      ),
    };
    const record = await run(hostWith(policy, { model: "haiku" }));
    expect(record.state).toBe("failed");
    expect(record.gap).toContain("claude-haiku-5-5");
    expect(record.gap).toContain("outside its band sonnet..sonnet");
    expect(record.observed[0]).toContain("picked sonnet");
  });

  test("failed when the ledger shows a model above the ceiling", async () => {
    const record = await run(hostWith(DEFAULT_POLICY, { model: "opus" }));
    expect(record.state).toBe("failed");
    expect(record.gap).toContain("claude-opus-5-5");
  });

  test("failed, quoting the refusal, when the host's own pick is outside its band", async () => {
    const host = { ...fakeHost({}), modelFor: () => "opus" as const };
    const record = await run(host);
    expect(record.state).toBe("failed");
    expect(record.observed[0]).toContain("model opus is outside the band for task type");
    expect(record.gap).toContain("policy");
  });
});

describe("model routing evaluation: gaps", () => {
  test("not-established when Claude is unavailable, with no run made", async () => {
    const record = await run(unavailableHost("claude is not installed"));
    expect(record.state).toBe("not-established");
    expect(record.observed.join(" ")).toContain("claude is not installed");
  });

  test("not-established when a run did not succeed", async () => {
    const record = await run(fakeHost({ outcome: "budget-exceeded" }));
    expect(record.state).toBe("not-established");
    expect(record.gap).toContain("ended budget-exceeded");
  });

  test("not-established, naming the dependency, when a ledger line is missing", async () => {
    const host = hostWith(DEFAULT_POLICY, { after: () => rm(join(dir, LEDGER), { force: true }) });
    const record = await run(host);
    expect(record.state).toBe("not-established");
    expect(record.gap).toContain("no RunSummary line");
    expect(record.gap).toContain("depends on telemetry");
  });

  test("not-established, naming the id, when the ledger records an unknown model", async () => {
    const after = async () => {
      const text = await readFile(join(dir, LEDGER), "utf8");
      await writeFile(join(dir, LEDGER), text.replaceAll("claude-haiku-5-5", "claude-mystery-1"));
    };
    const record = await run(hostWith(DEFAULT_POLICY, { after }));
    expect(record.state).toBe("not-established");
    expect(record.gap).toContain("claude-mystery-1");
  });

  test("not-established when the component is not built", async () => {
    const ctx = await evalCtx(repo, { "CLAUDE.md": "# Demo\n" }, fakeHost({}));
    const record = await modelRouting.evaluate(ctx);
    expect(record.state).toBe("not-established");
    expect(record.gap).toContain("component not built");
  });

  test("not-established when the config has no entry", async () => {
    const files = await built();
    const ctx = await evalCtx(repo, files, fakeHost({}), null);
    const record = await modelRouting.evaluate(ctx);
    expect(record.state).toBe("not-established");
    expect(record.gap).toContain('components["model-routing"]');
  });

  test("failed, without running, when the mirror differs from the plan", async () => {
    const files = await built();
    files[POLICY] = '{"edited":true}\n';
    const calls: AgentRunRequest[] = [];
    const ctx = await evalCtx(repo, files, fakeHost({}, calls));
    const record = await modelRouting.evaluate(ctx);
    expect(record.state).toBe("failed");
    expect(calls).toEqual([]);
    expect(record.gap).toContain("drifted");
  });

  test("not-established when the evidence file cannot be written", async () => {
    const ctx = await evalCtx(repo, await built(), fakeHost({}));
    ctx.writeWorkFile = async () => {
      throw new Error("disk full");
    };
    const record = await modelRouting.evaluate(ctx);
    expect(record.state).toBe("not-established");
    expect(record.gap).toContain("disk full");
  });

  test("the record carries the run time and revision", async () => {
    const record = await run(fakeHost({}));
    expect(record.component).toBe("model-routing");
    expect(record.ranAt).toBe("2026-10-27T12:00:00.000Z");
    expect(record.targetRevision).toMatch(/0123456789abcdef/);
  });

  test("proves from the studio folder, names it in the limit and leaves the repo untouched", async () => {
    const before = await snapshotDir(repo);
    const record = await run(fakeHost({}));
    expect(record.state).toBe("established");
    expect(record.limit).toBe(
      "two one-turn governed runs: they show which models the ledger recorded for these two " +
        `task types now, not what an interactive session or any other run used. Proved from ${dir} ` +
        "with the repo added; start Claude Code there to get the same behaviour.",
    );
    expect(await readFile(join(dir, LEDGER), "utf8")).toContain("RunSummary");
    expect(await snapshotDir(repo)).toEqual(before);
  });
});
