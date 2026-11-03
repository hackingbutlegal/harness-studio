import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { fakeRunner, type FakeScript } from "@/lib/agent/fake-runner";
import type { AgentRunRequest } from "@/lib/agent/types";
import { BadRequestError } from "@/lib/api/errors";
import { createHandlers, createProductionDeps, type HandlerDeps } from "@/lib/api/handlers";
import { autoBuildBusy } from "@/lib/auto-build/busy";
import { getComponent, type ComponentName } from "@/lib/components/registry";
import type { TargetConfig } from "@/lib/config/target-config";
import { defaultRunner } from "@/lib/evidence/git";
import { getJob, waitForJob, type Job, type JobEventMeta } from "@/lib/jobs/job-runner";
import {
  fakeGitnexus,
  type FakeGitnexusOptions,
} from "@/lib/settings-proposal/code-graph/fake-gitnexus";

const OK = { ok: true } as const;

/** A build order that leaves a dependency unsaved on purpose: memory's threads dir is invalid. */
const INVALID_MEMORY = { threadsDir: "../outside" };
const TOOLS_SETTINGS = {
  question: "Where does user input reach a shell?",
  rule: {
    id: "shell-exec",
    languages: ["typescript"],
    patterns: ["execSync($X)"],
    message: "shell",
  },
  paths: ["src"],
  extensions: [".ts"],
  shouldMatch: 'execSync("ls")',
  shouldNotMatch: '// execSync("ls")',
};

let store: string;
let repo: string;
let studio: string;
let requests: AgentRunRequest[];
let script: (req: AgentRunRequest) => FakeScript;

function config(): TargetConfig {
  return {
    id: "demo",
    repoPath: repo,
    studioPath: `${repo}_studio`,
    usage: "run-from-studio",
    label: "Demo",
    task: "find input handling flaws",
    agentInstructionFile: "CLAUDE.md",
    hooksFile: ".claude/settings.json",
    orchestration: { adapter: "no-runtime", handle: {} },
    readiness: [],
    commandAllowlist: [],
    containerEngine: "docker",
    detected: {
      packageScripts: { test: "node --test", build: "tsc -p ." },
      packageManager: "pnpm",
      languages: ["ts"],
      languageDirs: { ts: "src" },
      runMethod: "no-runtime",
      instructionFile: { path: "CLAUDE.md", existed: true },
      tools: { semgrep: false, just: false },
      originRemote: null,
      detectedAt: "2026-10-28T00:00:00.000Z",
    },
  };
}

function componentOf(req: AgentRunRequest): ComponentName {
  return req.purpose.replace("settings-proposal-", "") as ComponentName;
}

/** Every component answers with the app's own example, except the two scripted above. */
function defaultScript(req: AgentRunRequest): FakeScript {
  const name = componentOf(req);
  const settings =
    name === "memory"
      ? INVALID_MEMORY
      : name === "deterministic-tools"
        ? TOOLS_SETTINGS
        : getComponent(name).proposeSettings(config()).settings;
  return {
    structuredOutput: {
      settings,
      observed: [`${name}: read`],
      assumptions: [],
      open_questions: [],
    },
    costUsd: 0.1,
  };
}

function makeDeps(graph: FakeGitnexusOptions = {}, overrides: Partial<HandlerDeps> = {}) {
  const fake = fakeGitnexus(graph);
  const deps: HandlerDeps = {
    ...createProductionDeps(store),
    run: fake.run,
    agentRunner: fakeRunner((req) => script(req), requests),
    claudeAvailability: async () => ({ available: true, version: "fake", reason: null }),
    now: () => new Date("2026-10-28T12:00:00.000Z"),
    ...overrides,
  };
  return { deps, spawns: fake.spawns };
}

async function git(...args: string[]): Promise<string> {
  const result = await defaultRunner("git", ["-C", repo, ...args]);
  if (result.code !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

let lastJob: Job | null = null;

async function build(deps: HandlerDeps, body: Record<string, unknown> = {}) {
  const res = await createHandlers(deps).handleAutoBuild({ targetId: "demo", ...body }, OK);
  if ("refused" in res) throw new Error(`refused: ${res.reason}`);
  const job = await waitForJob(res.jobId);
  if (job.state !== "done") throw new Error(`job ${job.state}: ${job.error ?? ""}`);
  lastJob = job;
  return job.events.map((event) => event.message);
}

/** The structured meta of the last built job's events, in order. */
function metas(): JobEventMeta[] {
  const events = lastJob?.events ?? [];
  return events.flatMap((event) => (event.meta === undefined ? [] : [event.meta]));
}

beforeEach(async () => {
  store = await mkdtemp(join(tmpdir(), "hs-auto-store-"));
  repo = await realpath(await mkdtemp(join(tmpdir(), "hs-auto-repo-")));
  studio = `${repo}_studio`;
  requests = [];
  script = defaultScript;
  await git("init", "-q");
  await writeFile(join(repo, "CLAUDE.md"), "# demo\n", "utf8");
  await mkdir(join(repo, "src"));
  await writeFile(join(repo, "src", "a.ts"), "export const a = 1;\n", "utf8");
  await git("add", "-A");
  const identity = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
  await git(...identity, "-c", "commit.gpgsign=false", "commit", "-q", "-m", "init");
  const stored = await createHandlers(makeDeps().deps).handleConfirm({ confirm: config() }, OK);
  if ("refused" in stored) throw new Error(stored.reason);
});

afterEach(async () => {
  await rm(store, { recursive: true, force: true });
  await rm(repo, { recursive: true, force: true });
  await rm(studio, { recursive: true, force: true });
});

describe("handleAutoBuild", () => {
  test("proposes in build order, saves what validates, passes decisions on, writes files", async () => {
    const { deps, spawns } = makeDeps();
    const events = await build(deps);

    expect(events[0]).toBe("automated build with opus, budget $1 per component");
    expect(spawns.filter((s) => s.args[1] === "analyze")).toHaveLength(1);
    const proposed = requests.map(componentOf);
    expect(proposed[0]).toBe("local-validation");
    expect(proposed).toContain("hooks");
    expect(proposed).not.toContain("external-integrations");
    expect(requests.every((req) => req.model === "opus" && req.maxBudgetUsd === 1)).toBe(true);

    const cfg = await deps.readConfig("demo");
    expect(cfg.readiness.length).toBeGreaterThan(0);
    expect(cfg.components?.hooks).toBeDefined();
    expect(cfg.components?.memory).toBeUndefined();
    expect(cfg.components?.["deterministic-tools"]).toEqual(TOOLS_SETTINGS);

    const hooksPrompt = requests.find((req) => componentOf(req) === "hooks")?.prompt ?? "";
    expect(hooksPrompt).toContain("Settings already saved for this target");
    expect(hooksPrompt).toContain("- local-validation:");
    expect(hooksPrompt).not.toContain("- hooks:");

    expect(events).toContain("Memory: left as a proposal; 1 field(s) need attention: /threadsDir");
    expect(events.some((e) => e.startsWith("skipped External Integrations"))).toBe(true);
    expect(events.some((e) => /^wrote \d+ file\(s\)$/.test(e))).toBe(true);
    expect(events.at(-1)).toMatch(/^done: \d+ saved, 0 kept, 1 left as proposals, 1 skipped/);
    const steps = metas().filter((meta) => meta.kind === "step");
    expect(steps[0]).toMatchObject({ component: "local-validation", index: 0, state: "proposing" });
    expect(steps).toContainEqual(
      expect.objectContaining({ component: "memory", state: "left", detail: expect.any(String) }),
    );
    expect(steps.every((step) => step.total === steps[0]?.total)).toBe(true);
    const phases = metas()
      .filter((meta) => meta.kind === "phase")
      .map((meta) => meta.phase);
    expect(phases.slice(0, 1)).toEqual(["indexing"]);
    expect(phases.slice(-4)).toEqual(["planning", "writing", "writing", "done"]);
    expect(metas().at(-1)).toMatchObject({ phase: "done", written: expect.any(Number) });
    expect(await readFile(join(studio, "CLAUDE.md"), "utf8")).toContain("harness-studio");
    expect(await readFile(join(repo, "CLAUDE.md"), "utf8")).toBe("# demo\n");
    expect(await git("status", "--porcelain", "--untracked-files=all")).toBe("");
  });
});

describe("handleAutoBuild with saved settings and refusals", () => {
  test("keeps settings already saved and does not propose them again", async () => {
    const { deps } = makeDeps();
    const handlers = createHandlers(deps);
    const cfg = await deps.readConfig("demo");
    const withHooks = { ...cfg, components: { hooks: { job: "observe" } } };
    const stored = await handlers.handleConfirm({ confirm: withHooks, replace: true }, OK);
    if ("refused" in stored) throw new Error(stored.reason);
    const events = await build(deps, { model: "sonnet" });
    expect(requests.map(componentOf)).not.toContain("hooks");
    expect(events).toContain("Hooks: settings already saved, kept");
    expect(metas()).toContainEqual(expect.objectContaining({ component: "hooks", state: "kept" }));
    expect((await deps.readConfig("demo")).components?.hooks).toEqual({ job: "observe" });
    expect(requests.every((req) => req.model === "sonnet" && req.maxBudgetUsd === 0.5)).toBe(true);
  });

  test("refuses a model outside the band, a second build, and an unavailable Claude", async () => {
    const { deps } = makeDeps();
    const handlers = createHandlers(deps);
    expect(await handlers.handleAutoBuild({ targetId: "demo", model: "haiku" }, OK)).toMatchObject({
      refused: "demo",
      reason: expect.stringContaining("outside the settings-proposal band"),
    });

    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const gated = makeDeps({ gate });
    const first = await createHandlers(gated.deps).handleAutoBuild({ targetId: "demo" }, OK);
    if ("refused" in first) throw new Error(first.reason);
    expect(autoBuildBusy(gated.deps, "demo")).toBe(first.jobId);
    expect(await createHandlers(gated.deps).handleAutoBuild({ targetId: "demo" }, OK)).toEqual({
      refused: "demo",
      reason: `automated build ${first.jobId} is still running; wait for it to finish`,
    });
    expect(
      await createHandlers(gated.deps).handleSettingsProposal(
        { targetId: "demo", component: "hooks" },
        OK,
      ),
    ).toMatchObject({ reason: expect.stringContaining("automated build") });
    release();
    await waitForJob(first.jobId);

    const down = makeDeps(
      {},
      { claudeAvailability: async () => ({ available: false, version: null, reason: "gone" }) },
    );
    expect(await createHandlers(down.deps).handleAutoBuild({ targetId: "demo" }, OK)).toEqual({
      refused: "demo",
      reason: "Claude Code is unavailable: gone",
    });
  });

  test("stops before the next component when cancelled", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { deps } = makeDeps({ gate });
    const res = await createHandlers(deps).handleAutoBuild({ targetId: "demo" }, OK);
    if ("refused" in res) throw new Error(res.reason);
    const { cancelJob } = await import("@/lib/jobs/job-runner");
    cancelJob(res.jobId);
    release();
    const job = await waitForJob(res.jobId);
    expect(getJob(res.jobId)?.state).toBe(job.state);
    expect(job.events.some((e) => e.message.startsWith("cancelled before"))).toBe(true);
    expect(requests).toHaveLength(0);
  });
});

describe("handleAutoBuild with a component subset", () => {
  test("proposes, saves and writes only the requested components, in build order", async () => {
    const { deps } = makeDeps();
    const body = { targetId: "demo", components: ["hooks", "local-validation"] };
    const res = await createHandlers(deps).handleAutoBuild(body, OK);
    if ("refused" in res) throw new Error(res.reason);
    expect(res.detail).toBe(`auto-build job ${res.jobId} (local-validation, hooks) running`);
    const job = await waitForJob(res.jobId);
    expect(job.state).toBe("done");
    lastJob = job;
    const events = job.events.map((event) => event.message);

    expect(requests.map(componentOf)).toEqual(["local-validation", "hooks"]);
    expect(requests.every((req) => req.model === "opus" && req.maxBudgetUsd === 1)).toBe(true);
    expect(events[0]).toBe(
      "automated build with opus, budget $1 per component, components: local-validation, hooks",
    );
    expect(events.some((e) => e.startsWith("skipped"))).toBe(false);
    expect(events.at(-1)).toMatch(/^done: 2 saved, 0 kept, 0 left as proposals, 0 skipped/);
    const steps = metas().filter((meta) => meta.kind === "step");
    expect(steps.every((step) => step.total === 2)).toBe(true);
    expect(metas()).toContainEqual(
      expect.objectContaining({ phase: "planning", detail: expect.stringMatching(/across 2 /) }),
    );

    const cfg = await deps.readConfig("demo");
    expect(Object.keys(cfg.components ?? {})).toEqual(["hooks"]);
    expect(cfg.readiness.length).toBeGreaterThan(0);
    expect(await readFile(join(studio, ".claude", "settings.json"), "utf8")).toContain("hooks");
    await expect(readFile(join(studio, "scripts", "status.sh"), "utf8")).rejects.toThrow();
    expect(await git("status", "--porcelain", "--untracked-files=all")).toBe("");
  });

  test("refuses an unknown name and a component not recommended, starting nothing", async () => {
    const { deps } = makeDeps();
    const handlers = createHandlers(deps);
    const unknown = await handlers.handleAutoBuild(
      { targetId: "demo", components: ["hooks", "nope"] },
      OK,
    );
    expect(unknown).toEqual({
      refused: "demo",
      reason: expect.stringMatching(/^unknown component\(s\) nope; expected names from: local-/),
    });
    const external = await handlers.handleAutoBuild(
      { targetId: "demo", components: ["external-integrations"] },
      OK,
    );
    expect(external).toEqual({
      refused: "demo",
      reason:
        "not recommended for target demo: External Integrations: no git remote, so there is " +
        "no hosted repo to look up; leave external-integrations out",
    });
    expect(autoBuildBusy(deps, "demo")).toBeUndefined();
    expect(requests).toHaveLength(0);
    expect((await deps.readConfig("demo")).components).toBeUndefined();
  });

  test("an empty or malformed components list is a bad request", async () => {
    const handlers = createHandlers(makeDeps().deps);
    for (const components of [[], [""], "hooks"]) {
      await expect(handlers.handleAutoBuild({ targetId: "demo", components }, OK)).rejects.toThrow(
        BadRequestError,
      );
    }
  });
});
