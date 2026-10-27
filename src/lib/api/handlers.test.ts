import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { createHandlers, type HandlerDeps } from "@/lib/api/handlers";
import type { Adapter, ProbeResult } from "@/lib/adapters/types";
import type { TargetConfig } from "@/lib/config/target-config";
import type { Runner } from "@/lib/evidence/git";
import type { ResultRecord } from "@/lib/evidence/record";
import { startJob, waitForJob } from "@/lib/jobs/job-runner";
import type { DraftConfig } from "@/lib/onboarding/detect";

const OK = { ok: true } as const;
const DENIED = { ok: false, reason: "no token" } as const;

type Call = { method: string; args: unknown[] };

let workRoot: string;
let calls: Call[];
let files: Map<string, string>;
let configs: Map<string, TargetConfig>;

function cfgFor(id: string): TargetConfig {
  return {
    id,
    repoPath: join(workRoot, id),
    label: "Demo",
    task: "run the demo",
    agentInstructionFile: "CLAUDE.md",
    hooksFile: ".claude/settings.json",
    orchestration: { adapter: "no-runtime", handle: {} },
    readiness: [],
    commandAllowlist: [],
    containerEngine: "docker",
  };
}

const PROBES: ProbeResult[] = [
  { kind: "reach", ok: true, output: "HTTP 200" },
  { kind: "tool", ok: true, output: "psql 16" },
  { kind: "normal-operation", ok: true, output: "items listed" },
];

function fakeAdapter(): Adapter {
  return {
    start: async (cfg, runId) => {
      calls.push({ method: "adapter.start", args: [cfg.id, runId] });
      return { runId, label: `io.harness-studio.run=${runId}` };
    },
    stop: async (cfg, runId) => {
      calls.push({ method: "adapter.stop", args: [cfg.id, runId] });
    },
    status: async (cfg) => {
      calls.push({ method: "adapter.status", args: [cfg.id] });
      return { running: true, detail: "2 containers up" };
    },
    readiness: async () => PROBES,
  };
}

const fakeRunner: Runner = async (cmd) => ({ code: 1, stdout: "", stderr: `no ${cmd}` });

const DRAFT: DraftConfig = { repoPath: "/somewhere", candidates: [] } as unknown as DraftConfig;

function fakeDeps(): HandlerDeps {
  const adapter = fakeAdapter();
  const key = (repoPath: string, rel: string): string => `${repoPath}::${rel}`;
  return {
    run: fakeRunner,
    getAdapter: (name) => {
      if (name !== "no-runtime") throw new Error(`no adapter ${name}`);
      return adapter;
    },
    readConfig: async (targetId) => {
      const cfg = configs.get(targetId);
      if (cfg === undefined) throw new Error(`no config ${targetId}`);
      return cfg;
    },
    writeConfig: async (cfg) => {
      calls.push({ method: "writeConfig", args: [cfg] });
      configs.set(cfg.id, cfg);
    },
    detect: async (repoPath) => {
      calls.push({ method: "detect", args: [repoPath] });
      return DRAFT;
    },
    readRepoFile: async (repoPath, rel) => files.get(key(repoPath, rel)) ?? null,
    writeRepoFile: async (repoPath, rel, content) => {
      calls.push({ method: "writeRepoFile", args: [rel] });
      files.set(key(repoPath, rel), content);
    },
    removeRepoFile: async (repoPath, rel) => {
      calls.push({ method: "removeRepoFile", args: [rel] });
      files.delete(key(repoPath, rel));
    },
    writeResult: async (workDir, record) => {
      calls.push({ method: "writeResult", args: [workDir, record] });
      return join(workDir, "results", `${record.component}.json`);
    },
    jobs: { startJob },
    now: () => new Date("2026-10-27T12:00:00.000Z"),
  };
}

function repoFile(targetId: string, rel: string): string | undefined {
  return files.get(`${join(workRoot, targetId)}::${rel}`);
}

function setRepoFile(targetId: string, rel: string, content: string): void {
  files.set(`${join(workRoot, targetId)}::${rel}`, content);
}

function validApplyBody(): { targetId: string; planId: string } {
  return { targetId: "t", planId: "0".repeat(64) };
}

beforeEach(async () => {
  workRoot = await mkdtemp(join(tmpdir(), "handlers-"));
  calls = [];
  files = new Map();
  configs = new Map([
    ["t", cfgFor("t")],
    ["other", cfgFor("other")],
  ]);
});

afterEach(async () => {
  await rm(workRoot, { recursive: true, force: true });
});

const h = (): ReturnType<typeof createHandlers> => createHandlers(fakeDeps());

describe("handleOnboard", () => {
  test("returns the detector's draft for the repo path", async () => {
    expect(await h().handleOnboard({ repoPath: "/somewhere" })).toBe(DRAFT);
    expect(calls).toEqual([{ method: "detect", args: ["/somewhere"] }]);
  });

  test("throws on an invalid body", async () => {
    await expect(h().handleOnboard({ repoPath: 7 })).rejects.toThrow("repoPath");
    await expect(h().handleOnboard(null)).rejects.toThrow();
  });
});

describe("handleConfirm", () => {
  test("refuses when unauthorized and writes nothing", async () => {
    const res = await h().handleConfirm({ confirm: cfgFor("new") }, DENIED);
    expect(res).toEqual({ refused: "unauthorized", reason: "no token" });
    expect(calls).toEqual([]);
  });

  test("validates and stores the config when authorized", async () => {
    const res = await h().handleConfirm({ confirm: cfgFor("new") }, OK);
    expect(res).toEqual({ stored: cfgFor("new") });
    expect(calls).toEqual([{ method: "writeConfig", args: [cfgFor("new")] }]);
  });

  test("throws on an invalid config", async () => {
    await expect(h().handleConfirm({ confirm: { id: "x" } }, OK)).rejects.toThrow();
    expect(calls).toEqual([]);
  });
});

describe("handlePlan and handleApply", () => {
  test("handleApply is rejected without a token", async () => {
    const res = await h().handleApply(validApplyBody(), { ok: false, reason: "no token" });
    expect(res).toMatchObject({ refused: expect.any(String) });
  });

  test("an unauthorized apply of a real plan writes nothing and keeps the plan", async () => {
    const handlers = h();
    const plan = await handlers.handlePlan({ targetId: "t", component: "local-validation" });
    const body = { targetId: "t", planId: plan.id };
    expect(await handlers.handleApply(body, DENIED)).toEqual({
      refused: "unauthorized",
      reason: "no token",
    });
    expect(repoFile("t", "CLAUDE.md")).toBeUndefined();
    expect(await handlers.handleApply(body, OK)).toMatchObject({ applied: expect.any(Array) });
  });

  test("plans with diffs, applies once, then the plan id is gone", async () => {
    setRepoFile("t", "CLAUDE.md", "# Existing\n");
    const handlers = h();
    const plan = await handlers.handlePlan({ targetId: "t", component: "local-validation" });
    const paths = plan.changes.map((c) => c.path);
    expect(paths).toContain("CLAUDE.md");
    expect(Object.keys(plan.diffs).toSorted()).toEqual(paths.toSorted());
    expect(plan.diffs["CLAUDE.md"]).toContain("+++ b/CLAUDE.md");

    const res = await handlers.handleApply({ targetId: "t", planId: plan.id }, OK);
    expect(res).toEqual({ applied: expect.arrayContaining(paths) });
    expect(repoFile("t", "scripts/lab-up.sh")).toBeDefined();
    expect(repoFile("t", "CLAUDE.md")).toContain("# Existing");

    const again = await handlers.handleApply({ targetId: "t", planId: plan.id }, OK);
    expect(again).toEqual({ refused: plan.id, reason: "unknown or expired plan id" });
  });

  test("an unknown plan id is refused", async () => {
    const res = await h().handleApply(validApplyBody(), OK);
    expect(res).toEqual({ refused: "0".repeat(64), reason: "unknown or expired plan id" });
  });

  test("a plan made for another target is refused and writes nothing", async () => {
    const handlers = h();
    const plan = await handlers.handlePlan({ targetId: "t", component: "local-validation" });
    const res = await handlers.handleApply({ targetId: "other", planId: plan.id }, OK);
    expect(res).toEqual({ refused: plan.id, reason: expect.stringContaining("target t") });
    expect(calls.filter((c) => c.method === "writeRepoFile")).toEqual([]);
  });

  test("throws on invalid bodies", async () => {
    await expect(h().handlePlan({ targetId: "t" })).rejects.toThrow("component");
    await expect(h().handleApply({ planId: 3 }, OK)).rejects.toThrow();
  });
});

describe("handleLab", () => {
  test("refuses when unauthorized without touching the adapter", async () => {
    const res = await h().handleLab({ targetId: "t", action: "status" }, DENIED);
    expect(res).toEqual({ refused: "unauthorized", reason: "no token" });
    expect(calls).toEqual([]);
  });

  test("status delegates to the adapter", async () => {
    const res = await h().handleLab({ targetId: "t", action: "status" }, OK);
    expect(res).toEqual({ running: true, detail: "2 containers up" });
    expect(calls).toEqual([{ method: "adapter.status", args: ["t"] }]);
  });

  test("start records the run and starts it in a job", async () => {
    const res = await h().handleLab({ targetId: "t", action: "start" }, OK);
    if (!("jobId" in res) || res.jobId === undefined) throw new Error("expected a jobId");
    const recorded = JSON.parse(repoFile("t", ".work/lab-run.json") ?? "null");
    expect(recorded).toEqual({ runId: expect.any(String), startedAt: "2026-10-27T12:00:00.000Z" });
    expect(recorded.runId).toMatch(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);
    expect(res.detail).toBe(`start job ${res.jobId} running`);

    const job = await waitForJob(res.jobId);
    expect(job.state).toBe("done");
    expect(job.kind).toBe("lab-start");
    expect(calls).toContainEqual({ method: "adapter.start", args: ["t", recorded.runId] });
  });

  test("start is refused while a run is already recorded", async () => {
    setRepoFile("t", ".work/lab-run.json", JSON.stringify({ runId: "r1", startedAt: "x" }));
    const res = await h().handleLab({ targetId: "t", action: "start" }, OK);
    expect(res).toEqual({ refused: "t", reason: expect.stringContaining("r1") });
    expect(calls.filter((c) => c.method === "adapter.start")).toEqual([]);
  });

  test("stop without a recorded run is refused", async () => {
    const res = await h().handleLab({ targetId: "t", action: "stop" }, OK);
    expect(res).toEqual({
      refused: "t",
      reason: "no app-started run to stop (adopted resources are never stopped)",
    });
    expect(calls).toEqual([]);
  });

  test("stop stops the recorded run and removes the record", async () => {
    const handlers = h();
    const started = await handlers.handleLab({ targetId: "t", action: "start" }, OK);
    if (!("jobId" in started) || started.jobId === undefined) throw new Error("no start job");
    await waitForJob(started.jobId);
    const { runId } = JSON.parse(repoFile("t", ".work/lab-run.json") ?? "null");

    const res = await handlers.handleLab({ targetId: "t", action: "stop" }, OK);
    if (!("jobId" in res) || res.jobId === undefined) throw new Error("expected a jobId");
    expect(res.detail).toBe(`stop job ${res.jobId} running`);
    const job = await waitForJob(res.jobId);
    expect(job.state).toBe("done");
    expect(calls).toContainEqual({ method: "adapter.stop", args: ["t", runId] });
    expect(repoFile("t", ".work/lab-run.json")).toBeUndefined();
  });

  test("throws on an invalid action", async () => {
    await expect(h().handleLab({ targetId: "t", action: "restart" }, OK)).rejects.toThrow("action");
  });
});

describe("handleEvaluate", () => {
  test("handleEvaluate for local-validation returns a ResultRecord with a state in the tuple", async () => {
    const r = await h().handleEvaluate({ targetId: "t", component: "local-validation" }, OK);
    if ("refused" in r) throw new Error(`refused: ${r.reason}`);
    expect(["established", "blocked", "failed", "not-established", "not-needed"]).toContain(
      r.state,
    );
  });

  test("writes the result and the setup record and returns both evidence paths", async () => {
    const r = await h().handleEvaluate({ targetId: "t", component: "local-validation" }, OK);
    if ("refused" in r) throw new Error(`refused: ${r.reason}`);
    const workDir = join(workRoot, "t", ".work");
    expect(r.state).toBe("established");
    expect(r.evidencePaths).toEqual([
      join(workDir, "results", "local-validation.json"),
      join(workDir, "setup-record.md"),
    ]);
    const written = calls.find((c) => c.method === "writeResult");
    if (written === undefined) throw new Error("writeResult was not called");
    expect(written.args[0]).toBe(workDir);
    const stored = written.args[1] as ResultRecord;
    expect(stored.state).toBe("established");
    expect(stored.evidencePaths).toEqual([join(workDir, "setup-record.md")]);
    expect(repoFile("t", ".work/setup-record.md")).toContain("# local-validation");
  });

  test("is refused when unauthorized and runs nothing", async () => {
    const r = await h().handleEvaluate({ targetId: "t", component: "local-validation" }, DENIED);
    expect(r).toEqual({ refused: "unauthorized", reason: "no token" });
    expect(calls).toEqual([]);
  });

  test("throws on an invalid body or unknown component", async () => {
    await expect(h().handleEvaluate({ targetId: "t" }, OK)).rejects.toThrow("component");
    await expect(h().handleEvaluate({ targetId: "t", component: "nope" }, OK)).rejects.toThrow(
      "unknown component",
    );
  });
});
