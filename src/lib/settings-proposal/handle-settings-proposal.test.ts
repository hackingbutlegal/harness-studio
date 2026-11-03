import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { fakeRunner, type FakeScript } from "@/lib/agent/fake-runner";
import type { AgentRunRequest } from "@/lib/agent/types";
import { BadRequestError } from "@/lib/api/errors";
import { createHandlers, createProductionDeps, type HandlerDeps } from "@/lib/api/handlers";
import { targetView } from "@/lib/api/views";
import { buildView } from "@/lib/build/view";
import { EXAMPLE_CONFIG as HOOKS_EXAMPLE } from "@/lib/components/hooks/config";
import type { TargetConfig } from "@/lib/config/target-config";
import { defaultRunner } from "@/lib/evidence/git";
import { waitForJob } from "@/lib/jobs/job-runner";
import { cloneDir } from "@/lib/settings-proposal/code-graph/clone";
import {
  fakeGitnexus,
  writeFakeIndex,
  type FakeGitnexusOptions,
} from "@/lib/settings-proposal/code-graph/fake-gitnexus";
import { recordFile, type ProposalRecord } from "@/lib/settings-proposal/record";
import { UNVERIFIED_PROPOSAL } from "@/lib/settings-proposal/read";
import { promptView } from "@/lib/settings-proposal/view";

const OK = { ok: true } as const;

const GRAPH_JSON = JSON.stringify({
  processes: [{ summary: "deploy script runs release", step_count: 3 }],
  process_symbols: [{ name: "runRelease", filePath: "scripts/release.ts", startLine: 12 }],
  definitions: [],
});

const GOOD_ENVELOPE = {
  settings: HOOKS_EXAMPLE,
  observed: ["package.json: scripts.release = node scripts/release.js"],
  assumptions: ["kept the default deny patterns"],
  open_questions: ["should git push be denied for this task?"],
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
  };
}

function makeDeps(graph: FakeGitnexusOptions = {}, overrides: Partial<HandlerDeps> = {}) {
  const fake = fakeGitnexus({
    query: () => ({ code: 0, stdout: GRAPH_JSON, stderr: "" }),
    ...graph,
  });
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

async function propose(deps: HandlerDeps, component = "hooks"): Promise<string> {
  const res = await createHandlers(deps).handleSettingsProposal(
    { targetId: "demo", component },
    OK,
  );
  if ("refused" in res) throw new Error(`refused: ${res.reason}`);
  const job = await waitForJob(res.jobId);
  if (job.state !== "done") throw new Error(`job ${job.state}: ${job.error ?? ""}`);
  return res.jobId;
}

async function expectViewsShow(deps: HandlerDeps, jobId: string): Promise<void> {
  const view = await targetView(deps, "demo");
  const hooks = view.components.find((c) => c.name === "hooks");
  expect(hooks?.agentProposal?.job_id).toBe(jobId);
  const build = await buildView(deps, "demo");
  const byName = (name: string) =>
    build.components.find((c) => c.recommendation.component === name);
  expect(byName("hooks")?.agentProposal?.valid).toBe(true);
  expect(byName("memory")?.agentProposal).toBe(null);
}

async function record(component = "hooks"): Promise<ProposalRecord> {
  return JSON.parse(await readFile(join(studio, recordFile(component as "hooks")), "utf8"));
}

beforeEach(async () => {
  store = await mkdtemp(join(tmpdir(), "hs-proposal-store-"));
  repo = await realpath(await mkdtemp(join(tmpdir(), "hs-proposal-repo-")));
  studio = `${repo}_studio`;
  requests = [];
  script = () => ({ structuredOutput: GOOD_ENVELOPE, costUsd: 0.21 });
  await git("init", "-q");
  await writeFile(join(repo, "CLAUDE.md"), "# demo\n", "utf8");
  await writeFile(join(repo, "a.ts"), "export const a = 1;\n", "utf8");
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

describe("handleSettingsProposal", () => {
  test("runs a bounded sonnet request with the envelope schema and preserves the record", async () => {
    await writeFakeIndex(config());
    const { deps, spawns } = makeDeps();
    const jobId = await propose(deps);
    const [req] = requests;
    if (req === undefined) throw new Error("no agent request was made");
    expect(req).toMatchObject({
      taskType: "settings-proposal",
      purpose: "settings-proposal-hooks",
      model: "sonnet",
      maxBudgetUsd: 0.5,
      safeMode: true,
      restricted: true,
      permissionMode: "dontAsk",
      tools: ["Read", "Glob", "Grep"],
      cwd: repo,
    });
    expect((req.jsonSchema as { required: string[] }).required).toEqual([
      "settings",
      "observed",
      "assumptions",
      "open_questions",
    ]);
    expect(req.prompt).toContain("runRelease");
    expect(spawns.map((s) => s.args[1])).toEqual(["query", "query"]);

    const rec = await record();
    expect(rec).toMatchObject({
      component: "hooks",
      job_id: jobId,
      origin: "run",
      valid: true,
      errors: {},
      settings: HOOKS_EXAMPLE,
      observed: GOOD_ENVELOPE.observed,
      open_questions: GOOD_ENVELOPE.open_questions,
      run: { model: "sonnet", outcome: "success", cost_usd: 0.21 },
      code_graph: { available: true },
    });
    expect(rec.sources["/job"]).toBe("agent");
    for (const file of ["prompt.md", "response.json", "tool-calls.jsonl", "code-graph.txt"]) {
      await readFile(join(studio, ".work/settings-proposal/hooks", file), "utf8");
    }
    await expectViewsShow(deps, jobId);
  });

  test("indexes first when the graph is missing, and continues when indexing fails", async () => {
    const { deps, spawns } = makeDeps();
    await propose(deps);
    expect(spawns.map((s) => s.args[1])).toEqual(["analyze", "query", "query"]);
    expect(await git("status", "--porcelain", "--untracked-files=all")).toBe("");
    expect(existsSync(join(repo, ".gitnexus"))).toBe(false);

    await rm(join(cloneDir(config()), ".gitnexus"), { recursive: true, force: true });
    const failing = makeDeps({
      analyze: { code: 1, stdout: "", stderr: "boom" },
      writeMeta: false,
    });
    await propose(failing.deps);
    const rec = await record();
    expect(rec.code_graph.available).toBe(false);
    expect(rec.valid).toBe(true);
    expect(requests.at(-1)?.prompt).not.toContain("Knowledge-graph hints");
  });

  test("keeps invalid settings with their field errors and does not call them valid", async () => {
    await writeFakeIndex(config());
    script = () => ({
      structuredOutput: { ...GOOD_ENVELOPE, settings: { job: "control", denyPatterns: ["("] } },
    });
    await propose(makeDeps().deps);
    const rec = await record();
    expect(rec.valid).toBe(false);
    expect(Object.keys(rec.errors)).toEqual(["/denyPatterns/0"]);
    expect(rec.settings).toEqual({ job: "control", denyPatterns: ["("] });
  });
});

describe("handleSettingsProposal cross-check paths", () => {
  const cases = [
    { kind: "an existing file", contextFile: "CLAUDE.md", ok: true },
    { kind: "an existing directory", contextFile: "real-docs", ok: true },
    { kind: "a file through a symlink inside the repo", contextFile: "docs/context.md", ok: true },
    {
      kind: "a file through a symlink leaving the repo",
      contextFile: "away/context.md",
      ok: false,
    },
    { kind: "a path under a regular file", contextFile: "a.ts/context.md", ok: false },
    { kind: "a missing file", contextFile: "nope.md", ok: false },
  ];

  test.each(cases)(
    "preserves the record when the enrich context file is $kind",
    async ({ contextFile, ok }) => {
      await writeFakeIndex(config());
      await mkdir(join(repo, "real-docs"));
      await writeFile(join(repo, "real-docs", "context.md"), "# ctx\n", "utf8");
      await symlink("real-docs", join(repo, "docs"));
      await mkdir(join(store, "outside"));
      await writeFile(join(store, "outside", "context.md"), "# away\n", "utf8");
      await symlink(join(store, "outside"), join(repo, "away"));
      script = () => ({
        structuredOutput: { ...GOOD_ENVELOPE, settings: { job: "enrich", contextFile } },
      });
      await propose(makeDeps().deps);
      const rec = await record();
      expect(rec.settings).toEqual({ job: "enrich", contextFile });
      expect({ valid: rec.valid, errors: rec.errors }).toEqual({
        valid: ok,
        errors: ok ? {} : { "/contextFile": `${contextFile} does not exist in the repo` },
      });
    },
  );
});

describe("handleSettingsProposal output handling", () => {
  test("falls back to a JSON block in the reply text", async () => {
    await writeFakeIndex(config());
    script = () => ({
      structuredOutput: undefined,
      resultText: "Here you go:\n```json\n" + JSON.stringify(GOOD_ENVELOPE) + "\n```",
    });
    await propose(makeDeps().deps);
    const rec = await record();
    expect(rec.origin).toBe("text-fallback");
    expect(rec.valid).toBe(true);
    expect(rec.note).toContain("parsed from the reply text");
  });

  test("preserves a run that ended over budget with no settings", async () => {
    await writeFakeIndex(config());
    script = () => ({ outcome: "budget-exceeded", structuredOutput: undefined, resultText: "" });
    await propose(makeDeps().deps);
    const rec = await record();
    expect(rec).toMatchObject({
      origin: "none",
      settings: null,
      valid: false,
      note: "run ended budget-exceeded",
      run: { outcome: "budget-exceeded" },
    });
  });
});

describe("handleSettingsProposal refusals and trust", () => {
  test("refuses a second proposal for the same component and an index job meanwhile", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { deps } = makeDeps({ gate });
    const handlers = createHandlers(deps);
    const first = await handlers.handleSettingsProposal(
      { targetId: "demo", component: "hooks" },
      OK,
    );
    if ("refused" in first) throw new Error(first.reason);
    expect(
      await handlers.handleSettingsProposal({ targetId: "demo", component: "hooks" }, OK),
    ).toEqual({
      refused: "demo",
      reason: `proposal job ${first.jobId} for hooks is still running`,
    });
    expect(await handlers.handleCodeGraph({ targetId: "demo" }, OK)).toEqual({
      refused: "demo",
      reason: `settings proposal job ${first.jobId} is still running; wait for it to finish`,
    });
    release();
    expect((await waitForJob(first.jobId)).state).toBe("done");
  });

  test("refuses when Claude Code is unavailable, without running anything", async () => {
    const { deps } = makeDeps(
      {},
      {
        claudeAvailability: async () => ({ available: false, version: null, reason: "not found" }),
      },
    );
    const res = await createHandlers(deps).handleSettingsProposal(
      { targetId: "demo", component: "hooks" },
      OK,
    );
    expect(res).toEqual({ refused: "demo", reason: "Claude Code is unavailable: not found" });
    expect(requests).toHaveLength(0);
  });

  test("rejects an unknown component, an unauthorized caller and a bad body", async () => {
    const handlers = createHandlers(makeDeps().deps);
    await expect(
      handlers.handleSettingsProposal({ targetId: "demo", component: "nope" }, OK),
    ).rejects.toThrow(BadRequestError);
    expect(
      await handlers.handleSettingsProposal(
        { targetId: "demo", component: "hooks" },
        { ok: false, reason: "missing x-harness-token" },
      ),
    ).toEqual({ refused: "unauthorized", reason: "missing x-harness-token" });
  });

  test("does not show a record that changed after the app wrote it", async () => {
    await writeFakeIndex(config());
    const { deps } = makeDeps();
    await propose(deps);
    const path = join(studio, recordFile("hooks"));
    await writeFile(
      path,
      (await readFile(path, "utf8")).replace('"valid": true', '"valid": false'),
    );
    const view = await targetView(deps, "demo");
    const hooks = view.components.find((c) => c.name === "hooks");
    expect(hooks?.agentProposal).toBe(null);
    expect(hooks?.agentProposalError).toBe(UNVERIFIED_PROPOSAL);
  });
});

describe("promptView", () => {
  test("returns the copy variant with graph hints when an index exists", async () => {
    await writeFakeIndex(config());
    const { deps, spawns } = makeDeps();
    const view = await promptView(deps, "demo", "hooks");
    expect(view.component).toBe("hooks");
    expect(view.prompt.startsWith(`Repository: ${repo}`)).toBe(true);
    expect(view.prompt).toContain("fenced ```json block");
    expect(view.prompt).toContain("runRelease");
    expect(view.codeGraph.available).toBe(true);
    expect(spawns.every((s) => s.args[1] === "query")).toBe(true);
  });

  test("works without an index and refuses an unknown component", async () => {
    const { deps, spawns } = makeDeps();
    const view = await promptView(deps, "demo", "memory");
    expect(view.codeGraph.available).toBe(false);
    expect(spawns).toHaveLength(0);
    await expect(promptView(deps, "demo", "nope")).rejects.toThrow(BadRequestError);
  });
});
