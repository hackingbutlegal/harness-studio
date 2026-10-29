import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { BadRequestError } from "@/lib/api/errors";
import { createHandlers, createProductionDeps, type HandlerDeps } from "@/lib/api/handlers";
import { targetView } from "@/lib/api/views";
import { fakeRunner, type FakeScript } from "@/lib/agent/fake-runner";
import type { AgentRunRequest, AgentRunner } from "@/lib/agent/types";
import { UNVERIFIED_BASELINE } from "@/lib/baseline/read";
import type { BaselineRecord, ComparisonRecord } from "@/lib/baseline/record";
import { SURVEY_SCHEMA } from "@/lib/baseline/survey";
import { readResultHashes } from "@/lib/config/app-store";
import type { TargetConfig } from "@/lib/config/target-config";
import { defaultRunner, type Runner } from "@/lib/evidence/git";
import { sha256 } from "@/lib/generation/apply";
import { waitForJob } from "@/lib/jobs/job-runner";

const OK = { ok: true } as const;

const SURVEY_A = {
  what_it_is: "a demo service",
  how_it_runs: "npm start",
  input_boundaries: ["src/server.ts handleRequest"],
  first_tests: ["fuzz handleRequest: it parses the body"],
  cannot_determine: ["runtime config"],
  observed: ["README.md names npm start"],
  interpreted: ["it is an HTTP service"],
  open_questions: ["which port"],
};

const SURVEY_B = { ...SURVEY_A, first_tests: ["run scripts/readiness.sh", "fuzz the parser"] };

/** Real git; every other program is absent. */
const run: Runner = async (cmd, args, opts) => {
  if (cmd === "git") return defaultRunner(cmd, args, opts);
  return { code: 127, stdout: "", stderr: `${cmd}: not available in this test` };
};

let store: string;
let repo: string;
let studio: string;
let requests: AgentRunRequest[];
let clock: Date;
let script: (req: AgentRunRequest) => FakeScript;

function config(): TargetConfig {
  return {
    id: "demo",
    repoPath: repo,
    studioPath: `${repo}_studio`,
    usage: "run-from-studio",
    label: "Demo",
    task: "find input-handling flaws",
    agentInstructionFile: "CLAUDE.md",
    hooksFile: ".claude/settings.json",
    orchestration: { adapter: "no-runtime", handle: {} },
    readiness: [],
    commandAllowlist: [],
    containerEngine: "docker",
  };
}

function defaultScript(req: AgentRunRequest): FakeScript {
  if (req.safeMode === true) {
    return {
      toolCalls: [{ name: "Read", input: { file_path: join(repo, "README.md") } }],
      structuredOutput: SURVEY_A,
      costUsd: 0.01,
    };
  }
  return {
    toolCalls: [
      { name: "Read", input: { file_path: "threads/index.md" } },
      { name: "Read", input: { file_path: join(studio, "scripts/readiness.sh") } },
    ],
    structuredOutput: SURVEY_B,
    costUsd: 0.02,
  };
}

function makeDeps(overrides: Partial<HandlerDeps> = {}): HandlerDeps {
  return {
    ...createProductionDeps(store),
    run,
    agentRunner: fakeRunner((req) => script(req), requests),
    claudeAvailability: async () => ({ available: true, version: "fake", reason: null }),
    now: () => clock,
    ...overrides,
  };
}

async function git(...args: string[]): Promise<string> {
  const result = await defaultRunner("git", ["-C", repo, ...args]);
  if (result.code !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

async function put(rel: string, content: string): Promise<void> {
  await mkdir(join(repo, rel, ".."), { recursive: true });
  await writeFile(join(repo, rel), content, "utf8");
}

async function started(deps: HandlerDeps, body: Record<string, unknown>): Promise<string> {
  const res = await createHandlers(deps).handleBaseline({ targetId: "demo", ...body }, OK);
  if ("refused" in res) throw new Error(`refused: ${res.reason}`);
  const job = await waitForJob(res.jobId);
  if (job.state !== "done") throw new Error(`job ${job.state}: ${job.error ?? ""}`);
  return res.jobId;
}

/** Writes a file under the studio folder, where `.work/` lives. */
async function putStudio(rel: string, content: string): Promise<void> {
  await mkdir(join(studio, rel, ".."), { recursive: true });
  await writeFile(join(studio, rel), content, "utf8");
}

async function readJson<T>(rel: string): Promise<T> {
  return JSON.parse(await readFile(join(studio, rel), "utf8")) as T;
}

beforeEach(async () => {
  store = await mkdtemp(join(tmpdir(), "hs-baseline-store-"));
  repo = await realpath(await mkdtemp(join(tmpdir(), "hs-baseline-repo-")));
  studio = `${repo}_studio`;
  requests = [];
  clock = new Date("2026-10-27T12:00:00.000Z");
  script = defaultScript;
  await git("init", "-q");
  await put("README.md", "# demo\n");
  await git("add", "README.md");
  const identity = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
  await git(...identity, "-c", "commit.gpgsign=false", "commit", "-q", "-m", "init");
  const stored = await createHandlers(makeDeps()).handleConfirm({ confirm: config() }, OK);
  if ("refused" in stored) throw new Error(stored.reason);
});

afterEach(async () => {
  await rm(store, { recursive: true, force: true });
  await rm(repo, { recursive: true, force: true });
  await rm(studio, { recursive: true, force: true });
});

describe("handleBaseline capture", () => {
  test("runs the survey in safe mode, read-only and bounded with the band's floor", async () => {
    await started(makeDeps(), { action: "capture" });
    expect(requests).toHaveLength(1);
    const [req] = requests;
    expect(req).toMatchObject({
      purpose: "baseline",
      taskType: "baseline-survey",
      cwd: repo,
      workDir: join(studio, ".work"),
      model: "haiku",
      maxBudgetUsd: 0.5,
      tools: ["Read", "Glob", "Grep"],
      permissionMode: "dontAsk",
      safeMode: true,
      restricted: true,
      jsonSchema: SURVEY_SCHEMA,
    });
    expect(req?.settings).toBeUndefined();
    expect(req?.prompt).toContain("Task: find input-handling flaws");
    expect(req?.prompt).toContain("No command can be run and no network can be reached");
  });

  test("preserves the record, prompt, response and tool calls and hashes the record", async () => {
    await started(makeDeps(), { action: "capture", model: "sonnet", maxBudgetUsd: 1 });
    const text = await readFile(join(studio, ".work/baseline/baseline.json"), "utf8");
    const record = JSON.parse(text) as BaselineRecord;
    expect(record).toMatchObject({
      captured_at: "2026-10-27T12:00:00.000Z",
      target_revision: await git("rev-parse", "HEAD"),
      model_requested: "sonnet",
      max_budget_usd: 1,
      models: ["claude-sonnet-5-5"],
      cost_usd: 0.01,
      outcome: "success",
      complete: true,
      structured_output: SURVEY_A,
    });
    expect(record.tool_calls).toEqual([
      expect.objectContaining({ name: "Read", input: { file_path: join(repo, "README.md") } }),
    ]);
    expect(record.stream_path).toMatch(/\.work\/agent-runs\/.+\.jsonl$/);
    expect((await readResultHashes("demo", store))["baseline"]).toBe(sha256(text));
    const prompt = await readFile(join(studio, ".work/baseline/prompt.md"), "utf8");
    expect(prompt).toBe(`${record.prompt}\n`);
    const response = await readFile(join(studio, ".work/baseline/response.md"), "utf8");
    expect(response).toContain("## Input boundaries\n\n- src/server.ts handleRequest");
    const calls = await readFile(join(studio, ".work/baseline/tool-calls.jsonl"), "utf8");
    expect(
      calls
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l).name),
    ).toEqual(["Read"]);
  });
});

describe("handleBaseline inventory", () => {
  test("snapshots the harness inventory before the run", async () => {
    const block = "<!-- harness-studio:memory -->\nm\n<!-- /harness-studio:memory -->";
    await putStudio("CLAUDE.md", `# notes\n${block}\n<!-- harness-studio:broken -->\n`);
    const hooks = { hooks: { SessionStart: [{ hooks: [{ type: "command", command: "true" }] }] } };
    await putStudio(".claude/settings.json", JSON.stringify(hooks));
    await putStudio("threads/index.md", "# threads\n");
    await putStudio(".claude/skills/triage/SKILL.md", "x");
    await putStudio(".work/telemetry/ledger.jsonl", '{"a":1}\n{"a":2}\n');
    await started(makeDeps(), { action: "capture" });
    const record = await readJson<BaselineRecord>(".work/baseline/baseline.json");
    expect(record.inventory).toEqual({
      instruction_file: { path: "CLAUDE.md", present: true, marker_blocks: ["memory"] },
      hooks_file: {
        path: ".claude/settings.json",
        present: true,
        events: ["SessionStart"],
        problem: null,
      },
      readiness_script: false,
      threads_index: true,
      ledger_lines: 2,
      skills: ["triage"],
      components_built: [],
    });
  });

  test("records an empty repo as having no harness", async () => {
    await started(makeDeps(), { action: "capture" });
    const { inventory } = await readJson<BaselineRecord>(".work/baseline/baseline.json");
    expect(inventory.instruction_file.present).toBe(false);
    expect(inventory.hooks_file).toMatchObject({ present: false, events: [] });
    expect(inventory.ledger_lines).toBeNull();
    expect(inventory.skills).toEqual([]);
  });

  test("preserves a run that did not succeed, marked incomplete", async () => {
    script = () => ({ outcome: "budget-exceeded", structuredOutput: null });
    await started(makeDeps(), { action: "capture" });
    const record = await readJson<BaselineRecord>(".work/baseline/baseline.json");
    expect(record).toMatchObject({ outcome: "budget-exceeded", complete: false });
    const view = await targetView(makeDeps(), "demo");
    expect(view.summary.baseline.split("\n")[0]).toMatch(
      /^baseline incomplete: budget-exceeded; captured 2026-10-27 at revision [0-9a-f]{7} /,
    );
  });
});

describe("handleBaseline capture refusals", () => {
  test.each([
    [
      { model: "fable" },
      "model fable is outside the baseline-survey band (floor haiku, ceiling opus)",
    ],
    [{ maxBudgetUsd: 6 }, "budget $6 is over the $5 limit"],
  ])("refuses %j without running anything", async (extra, reason) => {
    const res = await createHandlers(makeDeps()).handleBaseline(
      { targetId: "demo", action: "capture", ...extra },
      OK,
    );
    expect(res).toEqual({ refused: "demo", reason: expect.stringContaining(reason) });
    expect(requests).toEqual([]);
  });

  test("refuses when Claude Code is unavailable", async () => {
    const deps = makeDeps({
      claudeAvailability: async () => ({ available: false, version: null, reason: "not on PATH" }),
    });
    const res = await createHandlers(deps).handleBaseline(
      { targetId: "demo", action: "capture" },
      OK,
    );
    expect(res).toEqual({ refused: "demo", reason: "Claude Code is unavailable: not on PATH" });
  });

  test("refuses a second job while one is running", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const inner = fakeRunner(defaultScript, requests);
    const gated: AgentRunner = async (req, opts) => {
      await gate;
      return inner(req, opts);
    };
    const handlers = createHandlers(makeDeps({ agentRunner: gated }));
    const first = await handlers.handleBaseline({ targetId: "demo", action: "capture" }, OK);
    if ("refused" in first) throw new Error(first.reason);
    const second = await handlers.handleBaseline({ targetId: "demo", action: "capture" }, OK);
    expect(second).toEqual({
      refused: "demo",
      reason: `baseline job ${first.jobId} is still running; wait for it to finish`,
    });
    release();
    expect((await waitForJob(first.jobId)).state).toBe("done");
  });

  test("refuses an unauthorized caller and rejects a bad body", async () => {
    const handlers = createHandlers(makeDeps());
    expect(
      await handlers.handleBaseline(
        { targetId: "demo", action: "capture" },
        {
          ok: false,
          reason: "no token",
        },
      ),
    ).toEqual({ refused: "unauthorized", reason: "no token" });
    await expect(
      handlers.handleBaseline({ targetId: "demo", action: "erase" }, OK),
    ).rejects.toThrow(BadRequestError);
    await expect(
      handlers.handleBaseline({ targetId: "demo", action: "capture", maxBudgetUsd: 0 }, OK),
    ).rejects.toThrow(BadRequestError);
  });
});

describe("reading the baseline back", () => {
  test("ignores a planted baseline and refuses to compare against it", async () => {
    await started(makeDeps(), { action: "capture" });
    const path = join(studio, ".work/baseline/baseline.json");
    const record = JSON.parse(await readFile(path, "utf8")) as BaselineRecord;
    await writeFile(path, JSON.stringify({ ...record, cost_usd: 0 }), "utf8");
    const view = await targetView(makeDeps(), "demo");
    expect(view.baseline.baseline).toBeNull();
    expect(view.baseline.error).toBe(UNVERIFIED_BASELINE);
    expect(view.summary.baseline).toMatch(/^not measured/);
    const res = await createHandlers(makeDeps()).handleBaseline(
      { targetId: "demo", action: "compare" },
      OK,
    );
    expect(res).toEqual({
      refused: "demo",
      reason: `no preserved baseline to compare against: ${UNVERIFIED_BASELINE}`,
    });
  });

  test("ignores a baseline file that was never hashed", async () => {
    await putStudio(".work/baseline/baseline.json", "{}");
    const view = await targetView(makeDeps(), "demo");
    expect(view.baseline).toMatchObject({ baseline: null, error: UNVERIFIED_BASELINE });
  });

  test("shows the verified baseline in the view with the band's models", async () => {
    await started(makeDeps(), { action: "capture" });
    const view = await targetView(makeDeps(), "demo");
    expect(view.baseline.baseline?.captured_at).toBe("2026-10-27T12:00:00.000Z");
    expect(view.baseline.models).toEqual(["haiku", "sonnet", "opus"]);
    expect(view.baseline.files).toEqual([
      ".work/baseline/response.md",
      ".work/baseline/prompt.md",
      ".work/baseline/baseline.json",
    ]);
    expect(view.claude).toEqual({ available: true, version: "fake", reason: null });
  });
});

const HOOKS = {
  hooks: { SessionStart: [{ hooks: [{ type: "command", command: "echo started" }] }] },
  apiKeyHelper: "echo secret",
};

describe("handleBaseline compare refusals", () => {
  test("refuses without a baseline, and with a model or budget override", async () => {
    const handlers = createHandlers(makeDeps());
    expect(await handlers.handleBaseline({ targetId: "demo", action: "compare" }, OK)).toEqual({
      refused: "demo",
      reason: "no preserved baseline to compare against",
    });
    const res = await handlers.handleBaseline(
      { targetId: "demo", action: "compare", model: "opus" },
      OK,
    );
    expect(res).toEqual({
      refused: "demo",
      reason: "compare re-uses the baseline's model and budget; omit model and budget",
    });
  });

  test("refuses to compare against an incomplete baseline", async () => {
    script = () => ({ outcome: "timeout" });
    await started(makeDeps(), { action: "capture" });
    const res = await createHandlers(makeDeps()).handleBaseline(
      { targetId: "demo", action: "compare" },
      OK,
    );
    expect(res).toEqual({
      refused: "demo",
      reason: "the baseline is incomplete (timeout); capture it again",
    });
  });
});

describe("handleBaseline compare", () => {
  test("re-runs the same survey with the repo's hooks and records the differences", async () => {
    await started(makeDeps(), { action: "capture", maxBudgetUsd: 0.75 });
    await putStudio(".claude/settings.json", JSON.stringify(HOOKS));
    clock = new Date("2026-10-28T09:30:00.000Z");
    await started(makeDeps(), { action: "compare" });
    const [base, harnessed] = requests;
    expect(harnessed).toMatchObject({
      purpose: "baseline-compare",
      prompt: base?.prompt,
      model: base?.model,
      maxBudgetUsd: 0.75,
      tools: base?.tools,
      safeMode: false,
      restricted: true,
      cwd: studio,
      addDirs: [repo],
      workDir: join(studio, ".work"),
    });
    expect(base).toMatchObject({ cwd: repo, workDir: join(studio, ".work") });
    expect(base?.addDirs).toBeUndefined();
    expect(harnessed?.settings).toEqual({ hooks: HOOKS.hooks });
    const rel = ".work/baseline/comparison-2026-10-28T09-30-00.000Z.json";
    const text = await readFile(join(studio, rel), "utf8");
    const record = JSON.parse(text) as ComparisonRecord;
    expect(record).toMatchObject({
      baseline_captured_at: "2026-10-27T12:00:00.000Z",
      settings_used: "the hooks from .claude/settings.json",
      read_threads_index: true,
      read_scripts: ["scripts/readiness.sh"],
    });
    expect(record.harnessed_run.hooks).toEqual([
      { hook_name: "SessionStart", event: "SessionStart", exit_code: 0, outcome: "success" },
    ]);
    expect(record.field_diff.find((d) => d.field === "first_tests")).toEqual({
      field: "first_tests",
      baseline_count: 1,
      harnessed_count: 2,
      same: false,
    });
    expect(record.field_diff.filter((d) => !d.same).map((d) => d.field)).toEqual(["first_tests"]);
    expect((await readResultHashes("demo", store))["baseline-comparison"]).toBe(sha256(text));
    const view = await targetView(makeDeps(), "demo");
    expect(view.baseline.comparisonPath).toBe(rel);
    expect(view.summary.baseline).toContain(
      "harnessed re-run 2026-10-28 (success, settings: the hooks from .claude/settings.json): " +
        "2 tool calls vs 1, $0.0200 vs $0.0100, 1 hooks fired, read threads/index.md: yes, " +
        "read scripts/: scripts/readiness.sh",
    );
  });

  test("runs without settings when the hooks file is invalid", async () => {
    await started(makeDeps(), { action: "capture" });
    await putStudio(".claude/settings.json", JSON.stringify({ hooks: { SessionStart: "nope" } }));
    await started(makeDeps(), { action: "compare" });
    expect(requests[1]?.settings).toBeUndefined();
    const view = await targetView(makeDeps(), "demo");
    expect(view.baseline.comparison?.settings_used).toMatch(
      /^none: the hooks in \.claude\/settings\.json are invalid/,
    );
    expect(view.baseline.comparison?.harnessed_run.hooks).toEqual([]);
  });

  test("hides a comparison made against an earlier baseline", async () => {
    await started(makeDeps(), { action: "capture" });
    clock = new Date("2026-10-28T00:00:00.000Z");
    await started(makeDeps(), { action: "compare" });
    clock = new Date("2026-10-29T00:00:00.000Z");
    await started(makeDeps(), { action: "capture" });
    const view = await targetView(makeDeps(), "demo");
    expect(view.baseline.comparison).toBeNull();
    expect(view.summary.baseline).toContain("harnessed re-run: not measured");
  });
});
