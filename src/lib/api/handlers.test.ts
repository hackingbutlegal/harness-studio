import { lstat, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { noPluginEval } from "@/lib/agent/fake-runner";
import { BadRequestError, NotFoundError } from "@/lib/api/errors";
import {
  createHandlers,
  createProductionDeps,
  removeTarget,
  type HandlerDeps,
} from "@/lib/api/handlers";
import { assertNoSymlinkParts, ensureRepoDir } from "@/lib/api/repo-fs";
import type { Adapter, ProbeResult } from "@/lib/adapters/types";
import { EXAMPLE_CONFIG as HOOKS_EXAMPLE } from "@/lib/components/hooks/config";
import { localValidation } from "@/lib/components/local-validation";
import { EXAMPLE_CONFIG as TELEMETRY_EXAMPLE } from "@/lib/components/telemetry/config";
import { writeAuthoritativeConfig, type RunRecord } from "@/lib/config/app-store";
import { studioPathFor } from "@/lib/config/studio";
import type { TargetConfig } from "@/lib/config/target-config";
import type { Runner } from "@/lib/evidence/git";
import type { ResultRecord } from "@/lib/evidence/record";
import { getJob, startJob, waitForJob } from "@/lib/jobs/job-runner";
import type { DraftConfig } from "@/lib/onboarding/detect";

const OK = { ok: true } as const;
const DENIED = { ok: false, reason: "no token" } as const;

type Call = { method: string; args: unknown[] };

let workRoot: string;
let calls: Call[];
let files: Map<string, string>;
let configs: Map<string, TargetConfig>;
let runRecords: Map<string, RunRecord>;
/** Repo path to the studio path a fake filesystem reports as the first free one. */
let takenStudios: Map<string, string>;
let startGate: Promise<void>;
let releaseStart: () => void;

function cfgFor(id: string): TargetConfig {
  return {
    id,
    repoPath: join(workRoot, id),
    studioPath: `${join(workRoot, id)}_studio`,
    usage: "run-from-studio",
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
      await startGate;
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

function fakeRepoFs(): Pick<
  HandlerDeps,
  "readRepoFile" | "writeRepoFile" | "removeRepoFile" | "ensureRepoDir"
> {
  const key = (repoPath: string, rel: string): string => `${repoPath}::${rel}`;
  return {
    readRepoFile: async (repoPath, rel) => files.get(key(repoPath, rel)) ?? null,
    writeRepoFile: async (repoPath, rel, content) => {
      calls.push({ method: "writeRepoFile", args: [rel] });
      files.set(key(repoPath, rel), content);
    },
    removeRepoFile: async (repoPath, rel) => {
      calls.push({ method: "removeRepoFile", args: [rel] });
      files.delete(key(repoPath, rel));
    },
    ensureRepoDir,
  };
}

function fakeRunRecords(): Pick<
  HandlerDeps,
  "readRunRecord" | "writeRunRecord" | "removeRunRecord"
> {
  return {
    readRunRecord: async (targetId) => runRecords.get(targetId),
    writeRunRecord: async (targetId, record) => {
      runRecords.set(targetId, record);
    },
    removeRunRecord: async (targetId) => {
      calls.push({ method: "removeRunRecord", args: [targetId] });
      runRecords.delete(targetId);
    },
  };
}

function fakeRemoveTarget(): Pick<HandlerDeps, "removeTarget" | "freeStudioPath"> {
  return {
    removeTarget: async (targetId) => {
      calls.push({ method: "removeTarget", args: [targetId] });
      configs.delete(targetId);
    },
    freeStudioPath: async (repoPath) => takenStudios.get(repoPath) ?? studioPathFor(repoPath),
  };
}

function fakeDeps(): HandlerDeps {
  const adapter = fakeAdapter();
  return {
    run: fakeRunner,
    getAdapter: (name) => {
      if (name !== "no-runtime" && name !== "compose") throw new Error(`no adapter ${name}`);
      return adapter;
    },
    readConfig: async (targetId) => {
      const cfg = configs.get(targetId);
      if (cfg === undefined) throw new Error(`no config ${targetId}`);
      return cfg;
    },
    listTargetIds: async () => [...configs.keys()].toSorted(),
    writeConfig: async (cfg) => {
      calls.push({ method: "writeConfig", args: [cfg] });
      configs.set(cfg.id, cfg);
      return [];
    },
    detect: async (repoPath) => {
      calls.push({ method: "detect", args: [repoPath] });
      return DRAFT;
    },
    ...fakeRepoFs(),
    ...fakeRunRecords(),
    ...fakeRemoveTarget(),
    writeResult: async (workDir, record) => {
      calls.push({ method: "writeResult", args: [workDir, record] });
      return join(workDir, "results", `${record.component}.json`);
    },
    assertNoSymlinkParts,
    listDir: async () => null,
    readResultHashes: async () => ({}),
    writeResultHash: async (targetId, component) => {
      calls.push({ method: "writeResultHash", args: [targetId, component] });
    },
    jobs: { startJob, getJob },
    agentRunner: async () => {
      throw new Error("no agent runs expected");
    },
    pluginEval: noPluginEval("no plugin evals expected"),
    claudeAvailability: async () => ({ available: false, version: null, reason: "test" }),
    now: () => new Date("2026-10-27T12:00:00.000Z"),
  };
}

/** A file under the target's studio folder, where every app write lands. */
function studioFile(targetId: string, rel: string): string | undefined {
  return files.get(`${join(workRoot, targetId)}_studio::${rel}`);
}

function setStudioFile(targetId: string, rel: string, content: string): void {
  files.set(`${join(workRoot, targetId)}_studio::${rel}`, content);
}

type Handlers = ReturnType<typeof createHandlers>;

async function planned(handlers: Handlers, body: unknown) {
  const res = await handlers.handlePlan(body, OK);
  if ("refused" in res) throw new Error(`plan refused: ${res.reason}`);
  return res;
}

function seedBuilt(targetId: string): void {
  const block =
    "<!-- harness-studio:local-validation -->\nx\n<!-- /harness-studio:local-validation -->";
  setStudioFile(targetId, "CLAUDE.md", `${block}\n`);
  for (const script of ["lab-up", "readiness", "stop"]) {
    setStudioFile(targetId, `scripts/${script}.sh`, "#!/usr/bin/env bash\n");
  }
}

function validApplyBody(): { targetId: string; planId: string } {
  return { targetId: "t", planId: "0".repeat(64) };
}

function jobIdOf(res: Awaited<ReturnType<ReturnType<typeof createHandlers>["handleLab"]>>) {
  if (!("jobId" in res) || res.jobId === undefined) {
    throw new Error(`expected a jobId, got ${JSON.stringify(res)}`);
  }
  return res.jobId;
}

beforeEach(async () => {
  workRoot = await mkdtemp(join(tmpdir(), "handlers-"));
  await mkdir(join(workRoot, "t"));
  await mkdir(join(workRoot, "t_studio"));
  await mkdir(join(workRoot, "other"));
  await mkdir(join(workRoot, "other_studio"));
  calls = [];
  files = new Map();
  configs = new Map([
    ["t", cfgFor("t")],
    ["other", cfgFor("other")],
  ]);
  runRecords = new Map();
  takenStudios = new Map();
  startGate = Promise.resolve();
  releaseStart = () => {};
});

afterEach(async () => {
  releaseStart();
  await rm(workRoot, { recursive: true, force: true });
});

const h = (): ReturnType<typeof createHandlers> => createHandlers(fakeDeps());

describe("handleOnboard", () => {
  test("returns the detector's draft for the repo path", async () => {
    expect(await h().handleOnboard({ repoPath: "/somewhere" })).toBe(DRAFT);
    expect(calls).toEqual([{ method: "detect", args: ["/somewhere"] }]);
  });

  test("refuses a relative path before detecting anything", async () => {
    await expect(h().handleOnboard({ repoPath: "rust-projects" })).rejects.toThrow(
      /"rust-projects" is relative; use an absolute path/,
    );
    await expect(h().handleOnboard({ repoPath: "./app" })).rejects.toThrow(BadRequestError);
    expect(calls).toEqual([]);
  });

  test("throws on an invalid body", async () => {
    await expect(h().handleOnboard({ repoPath: 7 })).rejects.toThrow("repoPath");
    await expect(h().handleOnboard(null)).rejects.toThrow(BadRequestError);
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
    expect(res).toEqual({ stored: cfgFor("new"), notes: [] });
    expect(calls).toEqual([{ method: "writeConfig", args: [cfgFor("new")] }]);
  });

  test("refuses a stored id unless replace is true, and writes nothing", async () => {
    const res = await h().handleConfirm({ confirm: cfgFor("t") }, OK);
    expect(res).toEqual({
      refused: "t",
      reason:
        `target t already exists at ${cfgFor("t").repoPath}; send replace: true to replace it, ` +
        "or open its page to edit it",
    });
    expect(calls).toEqual([]);
  });

  test("replaces a stored id when replace is true", async () => {
    const res = await h().handleConfirm({ confirm: cfgFor("t"), replace: true }, OK);
    expect(res).toEqual({ stored: cfgFor("t"), notes: [] });
    expect(calls).toEqual([{ method: "writeConfig", args: [cfgFor("t")] }]);
  });

  test("a new target whose studio folder is taken is refused with the free one", async () => {
    const cfg = cfgFor("new");
    takenStudios.set(cfg.repoPath, `${cfg.studioPath}_2`);
    const res = await h().handleConfirm({ confirm: cfg }, OK);
    expect(res).toEqual({
      refused: "new",
      reason:
        `studio folder ${cfg.studioPath} already exists; a new target takes ` +
        `${cfg.studioPath}_2. Detect the repo again to pick it up`,
    });
    expect(calls).toEqual([]);
  });

  test("a new target takes the numbered folder detection chose", async () => {
    const cfg = { ...cfgFor("new"), studioPath: `${cfgFor("new").studioPath}_2` };
    takenStudios.set(cfg.repoPath, cfg.studioPath);
    const res = await h().handleConfirm({ confirm: cfg }, OK);
    expect(res).toEqual({ stored: cfg, notes: [] });
  });

  test("a replaced target keeps its studio folder even when the plain one is free", async () => {
    const stored = { ...cfgFor("t"), studioPath: `${cfgFor("t").studioPath}_2` };
    configs.set("t", stored);
    const res = await h().handleConfirm({ confirm: stored, replace: true }, OK);
    expect(res).toEqual({ stored, notes: [] });
  });

  test("a replaced target cannot move to another studio folder", async () => {
    const moved = { ...cfgFor("t"), studioPath: `${cfgFor("t").studioPath}_2` };
    const res = h().handleConfirm({ confirm: moved, replace: true }, OK);
    await expect(res).rejects.toThrow(BadRequestError);
    await expect(res).rejects.toThrow(/cannot change from .*t_studio;/);
    expect(calls).toEqual([]);
  });

  test("throws on an invalid config", async () => {
    await expect(h().handleConfirm({ confirm: { id: "x" } }, OK)).rejects.toThrow(BadRequestError);
    expect(calls).toEqual([]);
  });

  test.each(["file", "project"])("a compose handle without %s is a bad request", async (key) => {
    const handle: Record<string, string> = { file: "compose.yml", project: "p" };
    delete handle[key];
    const cfg = { ...cfgFor("new"), orchestration: { adapter: "compose", handle } };
    const handlers = createHandlers({ ...fakeDeps(), getAdapter: () => fakeAdapter() });
    const confirm = handlers.handleConfirm({ confirm: cfg }, OK);
    await expect(confirm).rejects.toThrow(BadRequestError);
    await expect(confirm).rejects.toThrow(`"${key}"`);
    expect(calls).toEqual([]);
  });
});

describe("production writeConfig: repoPath", () => {
  const store = () => join(workRoot, "store");
  const confirm = (cfg: TargetConfig, replace = false) =>
    createHandlers({ ...createProductionDeps(store()), run: fakeRunner }).handleConfirm(
      { confirm: cfg, replace },
      OK,
    );
  /** Stores the config as an earlier confirm would have, so a later one is a replace. */
  const prestore = (cfg: TargetConfig) => writeAuthoritativeConfig(cfg, store());

  test("a missing repoPath is a bad request naming it, and nothing is stored", async () => {
    const cfg = { ...cfgFor("t"), repoPath: join(workRoot, "missing") };
    const res = confirm(cfg);
    await expect(res).rejects.toThrow(BadRequestError);
    await expect(res).rejects.toThrow(join(workRoot, "missing"));
    await expect(stat(join(store(), ".harness-studio"))).rejects.toThrow();
  });

  test("a file as repoPath is a bad request, and nothing is stored", async () => {
    const file = join(workRoot, "a-file");
    await writeFile(file, "x", "utf8");
    await expect(confirm({ ...cfgFor("t"), repoPath: file })).rejects.toThrow(BadRequestError);
    await expect(stat(join(store(), ".harness-studio"))).rejects.toThrow();
  });

  test("a studioPath other than the sibling _studio folder is a bad request", async () => {
    const res = confirm({ ...cfgFor("t"), studioPath: join(workRoot, "elsewhere") });
    await expect(res).rejects.toThrow(BadRequestError);
    await expect(res).rejects.toThrow(`${join(workRoot, "t")}_studio`);
    await expect(stat(join(store(), ".harness-studio"))).rejects.toThrow();
  });

  test("a new target whose plain sibling exists is refused naming the numbered one", async () => {
    const res = await confirm(cfgFor("t"));
    expect(res).toEqual({
      refused: "t",
      reason:
        `studio folder ${join(workRoot, "t_studio")} already exists; a new target takes ` +
        `${join(workRoot, "t_studio_2")}. Detect the repo again to pick it up`,
    });
    await expect(stat(join(store(), ".harness-studio"))).rejects.toThrow();
    await expect(stat(join(workRoot, "t_studio_2"))).rejects.toThrow();
  });

  test("a new target takes the numbered sibling and creates it", async () => {
    const cfg = { ...cfgFor("t"), studioPath: join(workRoot, "t_studio_2") };
    expect(await confirm(cfg)).toEqual({ stored: cfg, notes: [] });
    expect((await stat(join(workRoot, "t_studio_2", ".work"))).isDirectory()).toBe(true);
    await expect(stat(join(workRoot, "t_studio", ".work"))).rejects.toThrow();
  });

  test("a replaced target with a file at its studio path is a bad request naming it", async () => {
    await prestore(cfgFor("t"));
    await rm(join(workRoot, "t_studio"), { recursive: true });
    await writeFile(join(workRoot, "t_studio"), "x", "utf8");
    const res = confirm(cfgFor("t"), true);
    await expect(res).rejects.toThrow(BadRequestError);
    await expect(res).rejects.toThrow("move it aside");
  });

  test.each([
    { name: "a symlink to a directory", target: "outside" },
    { name: "a dangling symlink", target: "nowhere" },
  ])(
    "$name at a replaced target's studio path is a bad request; nothing lands at its target",
    async ({ target }) => {
      await prestore(cfgFor("t"));
      const linkTarget = join(workRoot, target);
      await mkdir(join(workRoot, "outside"));
      await rm(join(workRoot, "t_studio"), { recursive: true });
      await symlink(linkTarget, join(workRoot, "t_studio"));
      const res = confirm(cfgFor("t"), true);
      await expect(res).rejects.toThrow(BadRequestError);
      await expect(res).rejects.toThrow(/t_studio.*symlink/);
      await expect(stat(join(linkTarget, ".work"))).rejects.toThrow();
      expect((await lstat(join(workRoot, "t_studio"))).isSymbolicLink()).toBe(true);
    },
  );

  test("a repo that is not a git checkout confirms and creates the studio folder", async () => {
    await rm(join(workRoot, "t_studio"), { recursive: true });
    expect(await confirm(cfgFor("t"))).toEqual({ stored: cfgFor("t"), notes: [] });
    expect((await stat(join(workRoot, "t_studio", ".work"))).isDirectory()).toBe(true);
    await expect(stat(join(workRoot, "t", ".work"))).rejects.toThrow();
  });
});

const planBody = { targetId: "t", component: "local-validation" };

describe("handlePlan and handleApply", () => {
  test("handleApply is rejected without a token", async () => {
    const res = await h().handleApply(validApplyBody(), { ok: false, reason: "no token" });
    expect(res).toMatchObject({ refused: expect.any(String) });
  });

  test("an unauthorized apply of a real plan writes nothing and keeps the plan", async () => {
    const handlers = h();
    const plan = await planned(handlers, planBody);
    const body = { targetId: "t", planId: plan.id };
    expect(await handlers.handleApply(body, DENIED)).toEqual({
      refused: "unauthorized",
      reason: "no token",
    });
    expect(studioFile("t", "CLAUDE.md")).toBeUndefined();
    expect(await handlers.handleApply(body, OK)).toMatchObject({ applied: expect.any(Array) });
  });

  test("plans with diffs, applies once, then the plan id is gone", async () => {
    setStudioFile("t", "CLAUDE.md", "# Existing\n");
    const handlers = h();
    const plan = await planned(handlers, planBody);
    const paths = plan.changes.map((c) => c.path);
    expect(paths).toContain("CLAUDE.md");
    expect(Object.keys(plan.diffs).toSorted()).toEqual(paths.toSorted());
    expect(plan.diffs["CLAUDE.md"]).toContain("+++ b/CLAUDE.md");

    const res = await handlers.handleApply({ targetId: "t", planId: plan.id }, OK);
    expect(res).toEqual({ applied: expect.arrayContaining(paths) });
    expect(studioFile("t", "scripts/lab-up.sh")).toBeDefined();
    expect(studioFile("t", "CLAUDE.md")).toContain("# Existing");

    const again = await handlers.handleApply({ targetId: "t", planId: plan.id }, OK);
    expect(again).toEqual({ refused: plan.id, reason: "unknown plan id" });
  });

  test("a base-change refusal keeps the plan, so it applies once the base is restored", async () => {
    setStudioFile("t", "CLAUDE.md", "# Base\n");
    const handlers = h();
    const plan = await planned(handlers, planBody);
    const body = { targetId: "t", planId: plan.id };
    setStudioFile("t", "CLAUDE.md", "# Edited meanwhile\n");
    expect(await handlers.handleApply(body, OK)).toEqual({
      refused: "CLAUDE.md",
      reason: expect.stringContaining("changed since plan"),
    });
    setStudioFile("t", "CLAUDE.md", "# Base\n");
    expect(await handlers.handleApply(body, OK)).toMatchObject({ applied: expect.any(Array) });
  });
});

describe("handlePlan and handleApply refusals", () => {
  test("an unknown plan id is refused", async () => {
    const res = await h().handleApply(validApplyBody(), OK);
    expect(res).toEqual({ refused: "0".repeat(64), reason: "unknown plan id" });
  });

  test("a plan made for another target is unknown to it and writes nothing", async () => {
    const handlers = h();
    const plan = await planned(handlers, planBody);
    const res = await handlers.handleApply({ targetId: "other", planId: plan.id }, OK);
    expect(res).toEqual({ refused: plan.id, reason: "unknown plan id" });
    expect(calls.filter((c) => c.method === "writeRepoFile")).toEqual([]);
  });

  test("identical plans for two targets on one repo stay independent", async () => {
    configs.set("twin", { ...cfgFor("t"), id: "twin" });
    const handlers = h();
    const forT = await planned(handlers, planBody);
    const forTwin = await planned(handlers, { ...planBody, targetId: "twin" });
    expect(forTwin.id).toBe(forT.id);
    const applyT = await handlers.handleApply({ targetId: "t", planId: forT.id }, OK);
    expect(applyT).toMatchObject({ applied: expect.any(Array) });
    const applyTwin = await handlers.handleApply({ targetId: "twin", planId: forT.id }, OK);
    expect(applyTwin).toEqual({
      refused: expect.any(String),
      reason: expect.stringContaining("changed since plan"),
    });
  });

  test("a plan is refused when the target's repo path changed since planning", async () => {
    const handlers = h();
    const plan = await planned(handlers, planBody);
    const moved = { repoPath: join(workRoot, "other"), studioPath: join(workRoot, "other_studio") };
    configs.set("t", { ...cfgFor("t"), ...moved });
    const res = await handlers.handleApply({ targetId: "t", planId: plan.id }, OK);
    expect(res).toEqual({ refused: plan.id, reason: expect.stringContaining("plan again") });
    expect(calls.filter((c) => c.method === "writeRepoFile")).toEqual([]);
  });

  test("handlePlan refuses when unauthorized and keeps no plan", async () => {
    const handlers = h();
    expect(await handlers.handlePlan(planBody, DENIED)).toEqual({
      refused: "unauthorized",
      reason: "no token",
    });
    const plan = await localValidation.plan({
      cfg: cfgFor("t"),
      readFile: async () => null,
      readTarget: async () => null,
    });
    expect(await handlers.handleApply({ targetId: "t", planId: plan.id }, OK)).toEqual({
      refused: plan.id,
      reason: "unknown plan id",
    });
  });

  test("diffs cover only changed paths; unchanged paths are listed", async () => {
    const handlers = h();
    const first = await planned(handlers, planBody);
    for (const change of first.changes) setStudioFile("t", change.path, change.after);
    setStudioFile("t", "scripts/stop.sh", "# edited\n");
    const second = await planned(handlers, planBody);
    expect(Object.keys(second.diffs)).toEqual(["scripts/stop.sh"]);
    expect(second.unchanged.toSorted()).toEqual(
      ["CLAUDE.md", "scripts/lab-up.sh", "scripts/readiness.sh"].toSorted(),
    );
  });

  test("throws on invalid bodies", async () => {
    await expect(h().handlePlan({ targetId: "t" }, OK)).rejects.toThrow("component");
    await expect(h().handlePlan({ ...planBody, targetId: "nope" }, OK)).rejects.toThrow(
      NotFoundError,
    );
    await expect(h().handlePlan({ ...planBody, targetId: "../x" }, OK)).rejects.toThrow("slug");
    await expect(h().handleApply({ planId: 3 }, OK)).rejects.toThrow(BadRequestError);
  });
});

const COMPOSE = { adapter: "compose", handle: { file: "compose.yml", project: "demo" } } as const;

describe("handleLab", () => {
  beforeEach(() => {
    configs.set("t", { ...cfgFor("t"), orchestration: COMPOSE });
  });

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

  test("start records the run in the app store and starts it in a job", async () => {
    const res = await h().handleLab({ targetId: "t", action: "start" }, OK);
    const jobId = jobIdOf(res);
    const recorded = runRecords.get("t");
    expect(recorded).toEqual({
      runId: expect.stringMatching(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/),
      startedAt: "2026-10-27T12:00:00.000Z",
      jobId,
    });
    expect(res).toMatchObject({ detail: `start job ${jobId} running` });

    const job = await waitForJob(jobId);
    expect(job.state).toBe("done");
    expect(job.kind).toBe("lab-start");
    expect(calls).toContainEqual({ method: "adapter.start", args: ["t", recorded?.runId] });
    expect(studioFile("t", ".work/lab-run.json")).toBeUndefined();
  });

  test("start is refused while a run is already recorded", async () => {
    runRecords.set("t", { runId: "r1", startedAt: "x", jobId: "gone" });
    const res = await h().handleLab({ targetId: "t", action: "start" }, OK);
    expect(res).toEqual({
      refused: "t",
      reason: "run r1 was recorded by job gone, which is unknown; run stop to clear it",
    });
    expect(calls.filter((c) => c.method === "adapter.start")).toEqual([]);
  });

  test("a second start after a finished start names the finished job's state", async () => {
    const handlers = h();
    const jobId = jobIdOf(await handlers.handleLab({ targetId: "t", action: "start" }, OK));
    await waitForJob(jobId);
    const runId = runRecords.get("t")?.runId;
    expect(await handlers.handleLab({ targetId: "t", action: "start" }, OK)).toEqual({
      refused: "t",
      reason: `run ${runId} was recorded by job ${jobId}, which is done; run stop to clear it`,
    });
  });
});

describe("handleLab with the no-runtime adapter", () => {
  test.each(["start", "stop"] as const)("%s is refused and records nothing", async (action) => {
    const res = await h().handleLab({ targetId: "t", action }, OK);
    expect(res).toEqual({
      refused: "t",
      reason: `no managed runtime for this target; nothing to ${action} (use Check status)`,
    });
    expect(runRecords.size).toBe(0);
    expect(calls).toEqual([]);
  });

  test("status still probes the target", async () => {
    const res = await h().handleLab({ targetId: "t", action: "status" }, OK);
    expect(res).toEqual({ running: true, detail: "2 containers up" });
  });
});

describe("handleLab start and stop serialization", () => {
  beforeEach(() => {
    configs.set("t", { ...cfgFor("t"), orchestration: COMPOSE });
  });

  test("two concurrent starts: one is accepted, the other refused", async () => {
    const handlers = h();
    const results = await Promise.all([
      handlers.handleLab({ targetId: "t", action: "start" }, OK),
      handlers.handleLab({ targetId: "t", action: "start" }, OK),
    ]);
    const accepted = results.filter((r) => "jobId" in r);
    const refused = results.filter((r) => "refused" in r);
    expect(accepted).toHaveLength(1);
    expect(refused).toHaveLength(1);
    await waitForJob(jobIdOf(results.find((r) => "jobId" in r) ?? results[0]!));
    expect(calls.filter((c) => c.method === "adapter.start")).toHaveLength(1);
  });

  test("stop during an in-flight start is refused naming the job; the record survives", async () => {
    startGate = new Promise((resolve) => {
      releaseStart = resolve;
    });
    const handlers = h();
    const startJobId = jobIdOf(await handlers.handleLab({ targetId: "t", action: "start" }, OK));
    const res = await handlers.handleLab({ targetId: "t", action: "stop" }, OK);
    expect(res).toEqual({ refused: "t", reason: expect.stringContaining(`job ${startJobId}`) });
    expect(calls.filter((c) => c.method === "adapter.stop")).toEqual([]);
    expect(runRecords.get("t")?.jobId).toBe(startJobId);
    releaseStart();
    expect((await waitForJob(startJobId)).state).toBe("done");
  });

  test("stop without a recorded run is refused", async () => {
    const res = await h().handleLab({ targetId: "t", action: "stop" }, OK);
    expect(res).toEqual({
      refused: "t",
      reason: "no app-started run to stop (adopted resources are never stopped)",
    });
    expect(calls).toEqual([]);
  });

  test("a lab-run.json committed to the repo is ignored", async () => {
    setStudioFile("t", ".work/lab-run.json", JSON.stringify({ runId: "planted", startedAt: "x" }));
    const res = await h().handleLab({ targetId: "t", action: "stop" }, OK);
    expect(res).toEqual({ refused: "t", reason: expect.stringContaining("no app-started run") });
    expect(calls.filter((c) => c.method === "adapter.stop")).toEqual([]);
  });

  test("stop stops the recorded run and removes the record", async () => {
    const handlers = h();
    await waitForJob(jobIdOf(await handlers.handleLab({ targetId: "t", action: "start" }, OK)));
    const runId = runRecords.get("t")?.runId;

    const res = await handlers.handleLab({ targetId: "t", action: "stop" }, OK);
    const jobId = jobIdOf(res);
    expect(res).toMatchObject({ detail: `stop job ${jobId} running` });
    expect((await waitForJob(jobId)).state).toBe("done");
    expect(calls).toContainEqual({ method: "adapter.stop", args: ["t", runId] });
    expect(runRecords.has("t")).toBe(false);
  });

  test("start refuses a symlinked .work/jobs and starts nothing", async () => {
    const outside = join(workRoot, "outside");
    await mkdir(outside);
    await mkdir(join(workRoot, "t_studio", ".work"));
    await symlink(outside, join(workRoot, "t_studio", ".work", "jobs"));
    await expect(h().handleLab({ targetId: "t", action: "start" }, OK)).rejects.toThrow(
      ".work/jobs",
    );
    expect(runRecords.has("t")).toBe(false);
    expect(calls.filter((c) => c.method === "adapter.start")).toEqual([]);
  });

  test("throws on an invalid action", async () => {
    await expect(h().handleLab({ targetId: "t", action: "restart" }, OK)).rejects.toThrow("action");
  });
});

describe("handleEvaluate", () => {
  const body = { targetId: "t", component: "local-validation" };

  test("handleEvaluate for local-validation returns a ResultRecord with a state in the tuple", async () => {
    const r = await h().handleEvaluate(body, OK);
    if ("refused" in r) throw new Error(`refused: ${r.reason}`);
    expect(["established", "blocked", "failed", "not-established", "not-needed"]).toContain(
      r.state,
    );
  });

  test("reads the target repo, so an unbuilt component is not-established", async () => {
    const r = await h().handleEvaluate(body, OK);
    if ("refused" in r) throw new Error(`refused: ${r.reason}`);
    expect(r.state).toBe("not-established");
    expect(r.gap).toMatch(/^component not built: CLAUDE.md/);
  });

  test("writes the result and the setup record and returns both evidence paths", async () => {
    seedBuilt("t");
    const r = await h().handleEvaluate(body, OK);
    if ("refused" in r) throw new Error(`refused: ${r.reason}`);
    const workDir = join(workRoot, "t_studio", ".work");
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
    expect(studioFile("t", ".work/setup-record.md")).toContain("# local-validation");
    expect((await stat(join(workDir, "results"))).isDirectory()).toBe(true);
  });

  test("refuses a symlinked .work/results before writing anything", async () => {
    const outside = join(workRoot, "outside");
    await mkdir(outside);
    await mkdir(join(workRoot, "t_studio", ".work"));
    await symlink(outside, join(workRoot, "t_studio", ".work", "results"));
    await expect(h().handleEvaluate(body, OK)).rejects.toThrow(".work/results");
    expect(calls.filter((c) => c.method === "writeResult" || c.method === "writeRepoFile")).toEqual(
      [],
    );
  });

  test("is refused when unauthorized and runs nothing", async () => {
    const r = await h().handleEvaluate(body, DENIED);
    expect(r).toEqual({ refused: "unauthorized", reason: "no token" });
    expect(calls).toEqual([]);
  });

  test("throws a bad request on an invalid body or unknown component", async () => {
    await expect(h().handleEvaluate({ targetId: "t" }, OK)).rejects.toThrow("component");
    await expect(h().handleEvaluate({ targetId: "t", component: "nope" }, OK)).rejects.toThrow(
      BadRequestError,
    );
  });
});

describe("production writeConfig: mirror", () => {
  let store: string;
  let studio: string;
  let victim: string;

  beforeEach(async () => {
    store = join(workRoot, "store");
    studio = join(workRoot, "t_studio");
    victim = join(workRoot, "victim.txt");
    await writeFile(victim, "precious\n", "utf8");
    await mkdir(join(studio, ".work"));
    await writeAuthoritativeConfig(cfgFor("t"), store);
  });

  const prod = (run: Runner = fakeRunner) =>
    createHandlers({ ...createProductionDeps(store), run });
  const replace = (cfg: TargetConfig) => prod().handleConfirm({ confirm: cfg, replace: true }, OK);

  test("a planted .work/harness-studio.json.tmp symlink is never written through", async () => {
    await symlink(victim, join(studio, ".work", "harness-studio.json.tmp"));
    const res = await replace(cfgFor("t"));
    expect(res).toMatchObject({ stored: cfgFor("t") });
    expect(await readFile(victim, "utf8")).toBe("precious\n");
    const mirror = await readFile(join(studio, ".work", "harness-studio.json"), "utf8");
    expect(JSON.parse(mirror)).toEqual(cfgFor("t"));
  });

  test("a symlinked mirror is refused naming the path, and its target is unchanged", async () => {
    await symlink(victim, join(studio, ".work", "harness-studio.json.tmp"));
    await symlink(victim, join(studio, ".work", "harness-studio.json"));
    await expect(replace(cfgFor("t"))).rejects.toThrow(".work/harness-studio.json");
    expect(await readFile(victim, "utf8")).toBe("precious\n");
  });
});

describe("handleBuildPlan and handleBuildApply", () => {
  const buildComponents = { hooks: HOOKS_EXAMPLE, telemetry: TELEMETRY_EXAMPLE };
  const buildBody = { targetId: "t", components: ["hooks", "telemetry"] };

  beforeEach(() => {
    configs.set("t", { ...cfgFor("t"), components: buildComponents });
  });

  async function plannedBuild(handlers: Handlers) {
    const res = await handlers.handleBuildPlan(buildBody, OK);
    if ("refused" in res) throw new Error(`build plan refused: ${res.reason}`);
    return res;
  }

  test("plans both components, then applies them in one write", async () => {
    const handlers = h();
    const plan = await plannedBuild(handlers);
    expect(plan.components.map((c) => c.component)).toEqual(["hooks", "telemetry"]);
    expect(plan.diffs["CLAUDE.md"]).toContain("harness-studio:telemetry");
    expect(studioFile("t", "CLAUDE.md")).toBeUndefined();

    const res = await handlers.handleBuildApply({ targetId: "t", planId: plan.id }, OK);
    expect(res).toEqual({ applied: expect.arrayContaining(["CLAUDE.md"]) });
    expect(studioFile("t", "CLAUDE.md")).toContain("harness-studio:hooks");
  });

  test("a file edited after the preview refuses the whole build and writes nothing", async () => {
    setStudioFile("t", "CLAUDE.md", "# Base\n");
    const handlers = h();
    const plan = await plannedBuild(handlers);
    setStudioFile("t", "CLAUDE.md", "# Edited meanwhile\n");
    const res = await handlers.handleBuildApply({ targetId: "t", planId: plan.id }, OK);
    expect(res).toEqual({ refused: "CLAUDE.md", reason: expect.stringContaining("CLAUDE.md") });
    expect(studioFile("t", "CLAUDE.md")).toBe("# Edited meanwhile\n");
    expect(studioFile("t", ".claude/settings.json")).toBeUndefined();
  });

  test("unauthorized plan and apply are refused", async () => {
    const handlers = h();
    const expected = { refused: "unauthorized", reason: "no token" };
    expect(await handlers.handleBuildPlan(buildBody, DENIED)).toEqual(expected);
    expect(await handlers.handleBuildApply(validApplyBody(), DENIED)).toEqual(expected);
  });

  test("an unknown component name is a bad request", async () => {
    const body = { targetId: "t", components: ["nope"] };
    await expect(h().handleBuildPlan(body, OK)).rejects.toBeInstanceOf(BadRequestError);
  });

  test("a component without saved settings is a bad request naming it", async () => {
    configs.set("t", cfgFor("t"));
    await expect(h().handleBuildPlan(buildBody, OK)).rejects.toThrow(/hooks/);
  });
});

describe("removeTarget", () => {
  test("removes a stored target and reports its studio folder", async () => {
    const deps = fakeDeps();
    const result = await removeTarget(deps, "t");
    expect(result).toEqual({ removed: "t", studioPath: join(workRoot, "t_studio") });
    expect(calls).toEqual([{ method: "removeTarget", args: ["t"] }]);
    expect(await deps.listTargetIds()).toEqual(["other"]);
  });

  test("removes a target whose config cannot be read, without a studio path", async () => {
    const deps = { ...fakeDeps(), listTargetIds: async () => ["broken"] };
    const result = await removeTarget(deps, "broken");
    expect(result).toEqual({ removed: "broken", studioPath: null });
    expect(calls).toEqual([{ method: "removeTarget", args: ["broken"] }]);
  });

  test("throws NotFoundError for an unknown or malformed id and removes nothing", async () => {
    await expect(removeTarget(fakeDeps(), "nope")).rejects.toBeInstanceOf(NotFoundError);
    await expect(removeTarget(fakeDeps(), "../t")).rejects.toBeInstanceOf(NotFoundError);
    expect(calls).toEqual([]);
  });

  test("refuses while a lab run is recorded and keeps every file", async () => {
    runRecords.set("t", { runId: "r1", startedAt: "2026-10-27T12:00:00.000Z", jobId: "j1" });
    const result = await removeTarget(fakeDeps(), "t");
    expect(result).toEqual({
      refused: "t",
      reason: "target t has a lab run this app started; stop the lab before removing it",
    });
    expect(calls).toEqual([]);
  });
});
