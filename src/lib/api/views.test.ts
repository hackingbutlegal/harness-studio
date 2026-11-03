import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { BadRequestError, NotFoundError } from "@/lib/api/errors";
import {
  createHandlers,
  createProductionDeps,
  evalContext,
  recordResult,
  type HandlerDeps,
} from "@/lib/api/handlers";
import {
  decisionsOf,
  evaluateAll,
  proposalOf,
  listTargets,
  targetView,
  workFile,
  MAX_FILE_CHARS,
} from "@/lib/api/views";
import type { Adapter, ProbeResult } from "@/lib/adapters/types";
import { recommend } from "@/lib/build/recommend";
import { COMPONENT_NAMES, getComponent, type ComponentName } from "@/lib/components/registry";
import type { Component } from "@/lib/components/types";
import type { TargetConfig } from "@/lib/config/target-config";
import { defaultRunner, type Runner } from "@/lib/evidence/git";
import type { ComponentState } from "@/lib/evidence/record";
import { fakeRunner, noPluginEval } from "@/lib/agent/fake-runner";
import { waitForJob } from "@/lib/jobs/job-runner";

const OK = { ok: true } as const;

const PROBES: ProbeResult[] = [
  { kind: "reach", ok: true, output: "HTTP 200" },
  { kind: "tool", ok: true, output: "curl 8" },
  { kind: "normal-operation", ok: false, output: "500: db down" },
];

const adapter: Adapter = {
  start: async (_cfg, runId) => ({ runId, label: `io.harness-studio.run=${runId}` }),
  stop: async () => {},
  status: async () => ({ running: true, detail: "no-runtime" }),
  readiness: async () => PROBES,
};

/** Real git; every other program is absent, so no test touches containers or the network. */
const run: Runner = async (cmd, args, opts) => {
  if (cmd === "git") return defaultRunner(cmd, args, opts);
  return { code: 127, stdout: "", stderr: `${cmd}: not available in this test` };
};

let store: string;
let repo: string;
let studio: string;
let deps: HandlerDeps;

function config(): TargetConfig {
  return {
    id: "demo",
    repoPath: repo,
    studioPath: `${repo}_studio`,
    usage: "run-from-studio",
    label: "Demo",
    task: "validate locally",
    agentInstructionFile: "CLAUDE.md",
    hooksFile: ".claude/settings.local.json",
    orchestration: { adapter: "no-runtime", handle: {} },
    readiness: [{ kind: "reach", run: { command: "true" } }],
    commandAllowlist: [],
    containerEngine: "docker",
  };
}

async function onboardAndBuildValidation(): Promise<void> {
  const handlers = createHandlers(deps);
  const stored = await handlers.handleConfirm({ confirm: config() }, OK);
  if ("refused" in stored) throw new Error(stored.reason);
  const plan = await handlers.handlePlan({ targetId: "demo", component: "local-validation" }, OK);
  if ("refused" in plan) throw new Error(plan.reason);
  const applied = await handlers.handleApply({ targetId: "demo", planId: plan.id }, OK);
  if ("refused" in applied) throw new Error(applied.reason);
}

function resultPath(): string {
  return join(studio, ".work", "results", "local-validation.json");
}

function plantedRecord() {
  return {
    component: "local-validation",
    observed: [],
    interpreted: [],
    openQuestions: [],
    limit: "l",
    evidencePaths: [],
    gap: null,
    ranAt: "2026-10-27T12:00:00.000Z",
    targetRevision: "abc",
  };
}

beforeEach(async () => {
  store = await mkdtemp(join(tmpdir(), "hs-views-store-"));
  repo = await realpath(await mkdtemp(join(tmpdir(), "hs-views-repo-")));
  studio = `${repo}_studio`;
  await defaultRunner("git", ["-C", repo, "init", "-q"]);
  deps = {
    ...createProductionDeps(store),
    run,
    getAdapter: () => adapter,
    now: () => new Date("2026-10-27T12:00:00.000Z"),
  };
});

afterEach(async () => {
  await rm(store, { recursive: true, force: true });
  await rm(repo, { recursive: true, force: true });
});

describe("listTargets", () => {
  test("is empty before onboarding and lists a confirmed target after", async () => {
    expect(await listTargets(deps)).toEqual([]);
    await onboardAndBuildValidation();
    expect(await listTargets(deps)).toEqual([
      { id: "demo", label: "Demo", repoPath: repo, studioPath: studio, task: "validate locally" },
    ]);
  });

  test("lists an invalid stored config with its error instead of failing", async () => {
    await mkdir(join(store, ".harness-studio", "targets"), { recursive: true });
    await writeFile(join(store, ".harness-studio", "targets", "bad.json"), "{", "utf8");
    const [item] = await listTargets(deps);
    expect(item?.id).toBe("bad");
    expect(item?.error).toMatch(/Invalid JSON/);
  });
});

describe("targetView", () => {
  test("refuses an unknown target with NotFoundError", async () => {
    await expect(targetView(deps, "nope")).rejects.toThrow(NotFoundError);
    await expect(targetView(deps, "../x")).rejects.toThrow(NotFoundError);
  });

  test("lists every component in dependency order with built state and no result", async () => {
    await onboardAndBuildValidation();
    const view = await targetView(deps, "demo");
    expect(view.components.map((c) => c.name)).toEqual([...COMPONENT_NAMES]);
    const lv = view.components[0];
    expect(lv?.missing).toEqual([]);
    expect(lv?.result).toBeNull();
    expect(view.summary.rows[0]?.gap).toBe("built but not evaluated yet");
  });

  test("counts built components among the recommended ones in summary.build", async () => {
    const handlers = createHandlers(deps);
    await handlers.handleConfirm({ confirm: config() }, OK);
    const fresh = (await targetView(deps, "demo")).summary.build;
    const recommended = recommend(config(), new Set()).filter((r) => r.include === "yes");
    expect(fresh).toEqual({ built: 0, recommended: recommended.length });
    const plan = await handlers.handlePlan({ targetId: "demo", component: "local-validation" }, OK);
    if ("refused" in plan) throw new Error(plan.reason);
    await handlers.handleApply({ targetId: "demo", planId: plan.id }, OK);
    expect((await targetView(deps, "demo")).summary.build.built).toBe(1);
  });

  test("does not trust a result file the app did not write", async () => {
    await onboardAndBuildValidation();
    await mkdir(join(studio, ".work", "results"), { recursive: true });
    const planted = { ...plantedRecord(), state: "established" };
    await writeFile(resultPath(), JSON.stringify(planted), "utf8");
    const lv = (await targetView(deps, "demo")).components[0];
    expect(lv?.result).toBeNull();
    expect(lv?.resultError).toMatch(/not written by this app/);
  });

  test("shows a result it wrote, and stops trusting it once the file is edited", async () => {
    await onboardAndBuildValidation();
    await evaluateAll(deps, { targetId: "demo" });
    const before = (await targetView(deps, "demo")).components[0];
    expect(before?.result?.state).toBe("blocked");
    expect(before?.evidenceFiles).toEqual([
      ".work/results/local-validation.json",
      ".work/setup-record.md",
    ]);
    const text = await readFile(resultPath(), "utf8");
    await writeFile(resultPath(), text.replace('"blocked"', '"established"'), "utf8");
    const after = (await targetView(deps, "demo")).components[0];
    expect(after?.result).toBeNull();
    expect(after?.resultError).toMatch(/not written by this app/);
  });
});

describe("evaluateAll", () => {
  test("evaluates built components, skips unbuilt ones and writes the dated report", async () => {
    await onboardAndBuildValidation();
    const report = await evaluateAll(deps, { targetId: "demo" });
    const lv = report.rows[0];
    expect(lv?.component).toBe("local-validation");
    expect(lv?.state).toBe("blocked");
    expect(report.rows.slice(1).every((r) => !r.built && r.state === "not-established")).toBe(true);
    expect(report.topGap).toMatchObject({
      component: "hooks",
      state: "not-established",
      dependents: ["telemetry", "model-routing", "security-boundaries"],
    });
    expect(report.topGap?.gap).toMatch(/^not built/);
    expect(report.reportPath).toBe(join(studio, ".work", "evaluation-2026-10-27.md"));
    const md = await readFile(report.reportPath, "utf8");
    expect(md).toContain("| Local Validation | blocked |");
    const view = await targetView(deps, "demo");
    expect(view.summary.rows[0]?.state).toBe("blocked");
  });

  test("records an evaluation that throws, replacing the older result", async () => {
    await onboardAndBuildValidation();
    await evaluateAll(deps, { targetId: "demo" });
    const broken: Adapter = {
      ...adapter,
      readiness: async () => {
        throw new Error("adapter exploded");
      },
    };
    const report = await evaluateAll({ ...deps, getAdapter: () => broken }, { targetId: "demo" });
    expect(report.rows[0]?.gap).toBe("evaluation error: adapter exploded");
    const lv = (await targetView(deps, "demo")).components[0];
    expect(lv?.result?.state).toBe("not-established");
    expect(lv?.result?.gap).toBe("evaluation error: adapter exploded");
  });

  test("a single evaluate that throws also returns and stores the error record", async () => {
    await onboardAndBuildValidation();
    const broken: Adapter = {
      ...adapter,
      readiness: async () => {
        throw new Error("adapter exploded");
      },
    };
    const handlers = createHandlers({ ...deps, getAdapter: () => broken });
    const body = { targetId: "demo", component: "local-validation" };
    const record = await handlers.handleEvaluate(body, OK);
    if ("refused" in record) throw new Error(record.reason);
    expect(record.state).toBe("not-established");
    expect(record.interpreted[0]).toContain("adapter exploded");
    const lv = (await targetView(deps, "demo")).components[0];
    expect(lv?.result?.gap).toBe("evaluation error: adapter exploded");
  });

  test("refuses an invalid body and an unknown target", async () => {
    await expect(evaluateAll(deps, {})).rejects.toThrow(BadRequestError);
    await expect(evaluateAll(deps, { targetId: "nope" })).rejects.toThrow(NotFoundError);
  });
});

const EARLIER = "2026-10-01T09:00:00.000Z";
const NOW = "2026-10-27T12:00:00.000Z";
const LV = "local-validation";
const OI = "operational-interfaces";

/** Onboards with Operational Interfaces settings, then writes it and Local Validation. */
async function onboardAndBuildPair(): Promise<TargetConfig> {
  const handlers = createHandlers(deps);
  const listing = { name: "listing", command: "ls -la", description: "List the repo root" };
  const confirm = { ...config(), components: { [OI]: { commands: [listing] } } };
  const stored = await handlers.handleConfirm({ confirm }, OK);
  if ("refused" in stored) throw new Error(stored.reason);
  const plan = await handlers.handleBuildPlan({ targetId: "demo", components: [LV, OI] }, OK);
  if ("refused" in plan) throw new Error(plan.reason);
  const applied = await handlers.handleBuildApply({ targetId: "demo", planId: plan.id }, OK);
  if ("refused" in applied) throw new Error(applied.reason);
  return stored.stored;
}

/** Records a result for `name` the way the app does, dated before the run under test. */
async function seed(cfg: TargetConfig, name: ComponentName, state: ComponentState) {
  const record = { ...plantedRecord(), component: name, state, ranAt: EARLIER };
  await recordResult(deps, cfg, getComponent(name), record);
}

/** `deps` with no agent, logging each result written by component, in write order. */
function logging(): { deps: HandlerDeps; written: string[] } {
  const written: string[] = [];
  const logged: HandlerDeps = {
    ...deps,
    agentRunner: async () => {
      throw new Error("no agent runs expected");
    },
    pluginEval: noPluginEval("no plugin evals expected"),
    claudeAvailability: async () => ({ available: false, version: null, reason: "test" }),
    writeResult: async (workDir, record) => {
      written.push(record.component);
      return deps.writeResult(workDir, record);
    },
  };
  return { deps: logged, written };
}

function rowOf(report: { rows: { component: string; ranAt: string | null }[] }, name: string) {
  return report.rows.find((row) => row.component === name);
}

describe("evaluateAll with only: unresolved", () => {
  test("keeps an established row untouched, lists it in skipped and runs the rest", async () => {
    const cfg = await onboardAndBuildPair();
    await seed(cfg, LV, "established");
    await seed(cfg, OI, "failed");
    const lvBefore = await readFile(resultPath(), "utf8");
    const run = logging();
    const report = await evaluateAll(run.deps, { targetId: "demo", only: "unresolved" });
    expect(run.written).toEqual([OI]);
    expect(report.skipped).toEqual([LV]);
    expect(rowOf(report, LV)).toMatchObject({ state: "established", ranAt: EARLIER });
    expect(rowOf(report, OI)?.ranAt).toBe(NOW);
    expect(await readFile(resultPath(), "utf8")).toBe(lvBefore);
    const md = await readFile(report.reportPath, "utf8");
    expect(md).toContain(`not_rerun: ${LV} (last ran ${EARLIER})`);
    expect((await targetView(deps, "demo")).components[0]?.result?.state).toBe("established");
  });

  test("re-runs an established dependent after its dependency, in dependency order", async () => {
    const cfg = await onboardAndBuildPair();
    await seed(cfg, LV, "failed");
    await seed(cfg, OI, "established");
    const run = logging();
    const report = await evaluateAll(run.deps, { targetId: "demo", only: "unresolved" });
    expect(run.written).toEqual([LV, OI]);
    expect(report.skipped).toEqual([]);
    expect(report.rows.map((row) => row.component)).toEqual([...COMPONENT_NAMES]);
    expect(rowOf(report, OI)?.ranAt).toBe(NOW);
    expect(await readFile(report.reportPath, "utf8")).not.toContain("not_rerun");
  });

  test("runs a component whose stored result the app did not write", async () => {
    const cfg = await onboardAndBuildPair();
    await seed(cfg, OI, "not-needed");
    await writeFile(resultPath(), JSON.stringify({ ...plantedRecord(), state: "established" }));
    const run = logging();
    const report = await evaluateAll(run.deps, { targetId: "demo", only: "unresolved" });
    expect(run.written).toEqual([LV, OI]);
    expect(report.skipped).toEqual([]);
  });

  test("keeps a not-needed row, and leaves unbuilt components out of skipped", async () => {
    const cfg = await onboardAndBuildPair();
    await seed(cfg, LV, "established");
    await seed(cfg, OI, "not-needed");
    const run = logging();
    const report = await evaluateAll(run.deps, { targetId: "demo", only: "unresolved" });
    expect(run.written).toEqual([]);
    expect(report.skipped).toEqual([LV, OI]);
    expect(report.rows.filter((row) => !row.built).every((row) => row.ranAt === null)).toBe(true);
  });

  test("without only, every built component runs and nothing is skipped", async () => {
    const cfg = await onboardAndBuildPair();
    await seed(cfg, LV, "established");
    await seed(cfg, OI, "established");
    const run = logging();
    const report = await evaluateAll(run.deps, { targetId: "demo" });
    expect(run.written).toEqual([LV, OI]);
    expect(report.skipped).toEqual([]);
    expect([rowOf(report, LV)?.ranAt, rowOf(report, OI)?.ranAt]).toEqual([NOW, NOW]);
  });

  test("refuses an only other than unresolved", async () => {
    await onboardAndBuildPair();
    const body = { targetId: "demo", only: "failed" };
    await expect(evaluateAll(deps, body)).rejects.toThrow(BadRequestError);
  });
});

describe("workFile", () => {
  test("reads a .work file and truncates a large one", async () => {
    await onboardAndBuildValidation();
    await writeFile(join(studio, ".work", "big.txt"), "x".repeat(MAX_FILE_CHARS + 5), "utf8");
    const small = await workFile(deps, "demo", ".work/setup-record.md");
    expect(small.truncated).toBe(false);
    const big = await workFile(deps, "demo", ".work/big.txt");
    expect(big.truncated).toBe(true);
    expect(big.content).toHaveLength(MAX_FILE_CHARS);
  });

  test.each(["CLAUDE.md", ".work/../CLAUDE.md", "/etc/passwd"])(
    "refuses %j outside .work/",
    async (path) => {
      await onboardAndBuildValidation();
      await expect(workFile(deps, "demo", path)).rejects.toThrow(BadRequestError);
    },
  );

  test("refuses a path through a symlinked directory inside .work/", async () => {
    await onboardAndBuildValidation();
    await symlink(join(repo, ".git"), join(studio, ".work", "x"));
    await expect(workFile(deps, "demo", ".work/x/config")).rejects.toThrow(/x is a symlink/);
  });

  test("evidence writes refuse a symlinked directory inside .work/", async () => {
    await onboardAndBuildValidation();
    await symlink(join(repo, ".git"), join(studio, ".work", "x"));
    const ctx = evalContext(deps, config());
    await expect(ctx.writeWorkFile("x/hooks/a.sh", "x")).rejects.toThrow(/x is a symlink/);
    await expect(ctx.writeWorkFile("ok/a.txt", "x")).resolves.toBe(join(studio, ".work/ok/a.txt"));
  });

  test("answers a missing file with NotFoundError", async () => {
    await onboardAndBuildValidation();
    await expect(workFile(deps, "demo", ".work/none.md")).rejects.toThrow(NotFoundError);
  });
});

describe("decisions and example settings", () => {
  test("every component in the view lists decisions and Local Validation shows its probes", async () => {
    await onboardAndBuildValidation();
    const view = await targetView(deps, "demo");
    for (const component of view.components) {
      expect(component.decisions.length).toBeGreaterThan(0);
      for (const decision of component.decisions) {
        expect(decision.question).not.toBe("");
        expect(decision.why).not.toBe("");
      }
    }
    const example = view.components[0]?.proposal.settings;
    expect(Array.isArray(example)).toBe(true);
    expect((example as { kind: string }[]).map((p) => p.kind)).toEqual([
      "reach",
      "tool",
      "normal-operation",
    ]);
  });

  test("a component whose guide throws gives no decisions and no example", () => {
    const broken: Component = {
      ...getComponent("local-validation"),
      decisions: () => {
        throw new Error("decisions broke");
      },
      proposeSettings: () => {
        throw new Error("proposal broke");
      },
    };
    expect(decisionsOf(broken)).toEqual([]);
    expect(proposalOf(broken, config())).toEqual({ settings: undefined, sources: {} });
  });
});

describe("baseline in the views", () => {
  test("a target with no baseline shows none, the band and Claude's availability", async () => {
    await onboardAndBuildValidation();
    const unavailable = { available: false, version: null, reason: "not on PATH" };
    const view = await targetView({ ...deps, claudeAvailability: async () => unavailable }, "demo");
    expect(view.claude).toEqual(unavailable);
    expect(view.baseline).toEqual({
      baseline: null,
      comparison: null,
      comparisonPath: null,
      models: ["haiku", "sonnet", "opus"],
      defaultBudgetUsd: 0.5,
      maxBudgetUsd: 5,
      files: [],
    });
    expect(view.summary.baseline).toMatch(/^not measured/);
  });

  test("an availability check that throws is shown as unavailable", async () => {
    await onboardAndBuildValidation();
    const failing = async () => {
      throw new Error("spawn EACCES");
    };
    const view = await targetView({ ...deps, claudeAvailability: failing }, "demo");
    expect(view.claude).toEqual({ available: false, version: null, reason: "spawn EACCES" });
  });

  test("evaluate all compares against the captured baseline at the current revision", async () => {
    await onboardAndBuildValidation();
    const withClaude: HandlerDeps = {
      ...deps,
      agentRunner: fakeRunner({ structuredOutput: {} }),
      claudeAvailability: async () => ({ available: true, version: "fake", reason: null }),
    };
    const res = await createHandlers(withClaude).handleBaseline(
      { targetId: "demo", action: "capture" },
      OK,
    );
    if ("refused" in res) throw new Error(res.reason);
    expect((await waitForJob(res.jobId)).state).toBe("done");
    const result = await evaluateAll(withClaude, { targetId: "demo" });
    expect(result.baseline).toMatch(
      /components unchanged since the baseline|Local Validation: at baseline/,
    );
    const report = await readFile(join(studio, ".work", "evaluation-2026-10-27.md"), "utf8");
    expect(report).toMatch(
      /- baseline captured 2026-10-27 at revision \S+ \(revision comparison unknown\)/,
    );
  });
});
