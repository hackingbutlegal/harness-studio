import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { beforeAll, describe, expect, test } from "vitest";

import {
  fakeHost,
  unavailableHost,
  type FakeScript,
  type ScriptFor,
} from "@/lib/agent/fake-runner";
import type { AgentHost } from "@/lib/agent/policy";
import type { AgentRunRequest } from "@/lib/agent/types";
import { BadRequestError } from "@/lib/api/errors";
import { memory } from "@/lib/components/memory";
import { CANARY, CANARY_EVIDENCE, CANARY_INDEX } from "@/lib/components/memory/check";
import { EXAMPLE_CONFIG, type MemoryConfig } from "@/lib/components/memory/config";
import type { EvalCtx, GenCtx } from "@/lib/components/types";
import type { TargetConfig } from "@/lib/config/target-config";
import type { Runner } from "@/lib/evidence/git";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const NOW = new Date("2026-10-27T12:00:00.000Z");
const TASK = "find authorization flaws in the demo API";
const NONCE_PATTERN = /harness-studio-nonce-[0-9a-f]{12}/;

let repoPath = "";
let studioPath = "";

beforeAll(async () => {
  repoPath = await mkdtemp(join(tmpdir(), "memory-test-"));
  studioPath = `${repoPath}_studio`;
});

function cfgWith(entry: MemoryConfig | undefined): TargetConfig {
  return {
    id: "demo",
    repoPath,
    studioPath: `${repoPath}_studio`,
    usage: "run-from-studio",
    label: "Demo",
    task: TASK,
    agentInstructionFile: "CLAUDE.md",
    hooksFile: ".claude/settings.json",
    orchestration: { adapter: "no-runtime", handle: {} },
    readiness: [],
    commandAllowlist: [],
    containerEngine: "docker",
    ...(entry === undefined ? {} : { components: { memory: entry } }),
  };
}

function genCtx(files: Record<string, string>, entry: MemoryConfig = {}): GenCtx {
  return {
    cfg: cfgWith(entry),
    readFile: async (p) => files[p] ?? null,
    readTarget: async (p) => files[p] ?? null,
  };
}

function unconfigured(files: Record<string, string>): GenCtx {
  return {
    cfg: cfgWith(undefined),
    readFile: async (p) => files[p] ?? null,
    readTarget: async (p) => files[p] ?? null,
  };
}

type Files = Record<string, string>;

async function built(entry: MemoryConfig = {}, base: Files = { "CLAUDE.md": "# Demo\n" }) {
  const files: Files = { ...base };
  const plan = await memory.plan(genCtx(files, entry));
  for (const change of plan.changes) files[change.path] = change.after;
  return files;
}

function file(files: Files, path: string): string {
  const content = files[path];
  if (content === undefined) throw new Error(`no file ${path}`);
  return content;
}

const gitRunner: Runner = async () => ({ code: 0, stdout: `${SHA}\n`, stderr: "" });

type World = { ctx: EvalCtx; written: Files; files: Files };

function world(files: Files, agent: AgentHost, entry: MemoryConfig = {}): World {
  const written: Files = {};
  const ctx: EvalCtx = {
    cfg: cfgWith(entry),
    adapter: {
      start: async () => ({ runId: "r1", label: "x" }),
      stop: async () => undefined,
      status: async () => ({ running: false, detail: "n/a" }),
      readiness: async () => [],
    },
    run: gitRunner,
    readFile: async (p) => files[p] ?? null,
    readTarget: async (p) => files[p] ?? null,
    writeWorkFile: async (rel, content) => {
      written[rel] = content;
      return join(studioPath, ".work", rel);
    },
    agent,
    now: () => NOW,
  };
  return { ctx, written, files };
}

function nonceOf(written: Files): string {
  const match = NONCE_PATTERN.exec(file(written, CANARY.evidence));
  if (match === null) throw new Error("no nonce in the canary evidence");
  return match[0];
}

const evidenceRead = { name: "Read", input: { file_path: join(studioPath, CANARY_EVIDENCE) } };

function goodAnswer(nonce: string, sourcePath = CANARY_EVIDENCE): FakeScript {
  return {
    toolCalls: [
      { name: "Read", input: { file_path: join(studioPath, CANARY_INDEX) } },
      {
        name: "Read",
        input: { file_path: join(studioPath, CANARY_EVIDENCE) },
        output: `## Observed response\n\n${nonce}`,
      },
    ],
    structuredOutput: { tested: "a canary read", observed: nonce, source_path: sourcePath },
  };
}

async function run(
  script: (w: () => Files, nonce: string) => ScriptFor,
  entry: MemoryConfig = {},
  calls: AgentRunRequest[] = [],
) {
  const files = await built(entry);
  let current: Files = {};
  const scripted = (req: AgentRunRequest): FakeScript => {
    const chosen = script(() => current, nonceOf(current));
    return typeof chosen === "function" ? chosen(req) : chosen;
  };
  const w = world(files, fakeHost(scripted, calls), entry);
  current = w.written;
  const record = await memory.evaluate(w.ctx);
  return { record, ...w, calls };
}

describe("memory registration", () => {
  test("is registered under its name with its title and evidence file", () => {
    expect(memory.title).toBe("Memory");
    expect(memory.dependsOn).toEqual([]);
    expect(memory.evidenceFile).toBe(".work/evidence/memory.md");
    expect(memory.describe()).toMatch(/unprompted/);
    expect(memory.decisions().length).toBeGreaterThan(0);
    expect(memory.proposeSettings(cfgWith(undefined)).settings).toEqual({
      ...EXAMPLE_CONFIG,
      seed: { ...EXAMPLE_CONFIG.seed, question: TASK },
    });
  });
});

describe("memory.plan", () => {
  test("refuses a config without the component entry, showing an example", async () => {
    const plan = memory.plan(unconfigured({}));
    await expect(plan).rejects.toBeInstanceOf(BadRequestError);
    await expect(plan).rejects.toThrow(/target "demo" has no components\["memory"\] config/);
  });

  test("proposes the instruction file, the index, the seed thread and its evidence", async () => {
    const plan = await memory.plan(genCtx({}));
    expect(plan.changes.map((c) => c.path)).toEqual([
      "CLAUDE.md",
      "threads/index.md",
      "threads/thr-001/index.md",
      "threads/thr-001/evidence/E-001.md",
    ]);
    expect(plan.changes.every((c) => c.before === null)).toBe(true);
  });

  test("the seed thread uses the target's task when the config has no seed", async () => {
    const files = await built();
    const thread = file(files, "threads/thr-001/index.md");
    expect(thread.startsWith("---\nid: thr-001\nstatus: active\n---\n")).toBe(true);
    expect(thread).toContain(`## Question\n\n${TASK}\n`);
    expect(thread).toContain("## Current assessment\n\nNot assessed yet.\n");
    expect(thread).toContain("- [E-001: first check](evidence/E-001.md)");
    expect(thread).toContain("## Next action\n\n");
    expect(thread).toContain("## Reopen condition\n\n");
  });

  test("the seed thread uses the configured question, assessment and next action", async () => {
    const files = await built(EXAMPLE_CONFIG);
    const thread = file(files, "threads/thr-001/index.md");
    expect(thread).toContain(EXAMPLE_CONFIG.seed?.question);
    expect(thread).toContain(EXAMPLE_CONFIG.seed?.assessment);
    expect(thread).toContain(EXAMPLE_CONFIG.seed?.nextAction);
    expect(thread).not.toContain(TASK);
  });

  test("the evidence template has the book's frontmatter and sections", async () => {
    const evidence = file(await built(), "threads/thr-001/evidence/E-001.md");
    expect(evidence).toContain(
      "---\nid: E-001\nthread: thr-001\ntarget_revision: fill in at test time\n" +
        "configuration: local-test\n---\n",
    );
    const headings = evidence.split("\n").filter((l) => l.startsWith("## "));
    expect(headings).toEqual([
      "## Conditions",
      "## Request",
      "## Observed response",
      "## Target-state check",
      "## Limit",
    ]);
  });

  test("the index lists the seed thread in a table with its path", async () => {
    const index = file(await built(), "threads/index.md");
    expect(index).toContain("discovery point");
    expect(index).toContain("| id | status | question | next action | path |");
    expect(index).toContain(`| thr-001 | active | ${TASK} |`);
    expect(index).toContain("| threads/thr-001/index.md |");
  });

  test("the instruction block states the pointer and the rules", async () => {
    const claude = file(await built(), "CLAUDE.md");
    expect(claude.startsWith("# Demo\n")).toBe(true);
    expect(claude).toContain("<!-- harness-studio:memory -->");
    expect(claude).toContain("read `threads/index.md`");
    expect(claude).toContain("Follow a thread's evidence links before");
    expect(claude).toContain("one evidence record per atomic check");
    expect(claude).toContain("`target_revision`");
    expect(claude).toContain("update the thread's row in the index");
    expect(claude).toContain("Cite the path of each record");
    expect(claude).toContain("Preserve only the atomic re-test, not every request");
    expect(claude).toContain("Keep each index row to one line");
    expect(claude).toContain("Do not record what the repo already says");
    for (const line of claude.split("\n")) expect(line.length).toBeLessThanOrEqual(100);
  });
});

describe("memory.plan: existing files", () => {
  test("a custom threadsDir moves every path and the pointer", async () => {
    const files = await built({ threadsDir: "research/threads" });
    expect(Object.keys(files).sort()).toEqual([
      "CLAUDE.md",
      "research/threads/index.md",
      "research/threads/thr-001/evidence/E-001.md",
      "research/threads/thr-001/index.md",
    ]);
    expect(file(files, "CLAUDE.md")).toContain("read `research/threads/index.md`");
  });

  test("re-planning an applied repo is a no-op with a stable id", async () => {
    const files = await built(EXAMPLE_CONFIG);
    const again = await memory.plan(genCtx(files, EXAMPLE_CONFIG));
    for (const change of again.changes) expect(change.after).toBe(change.before);
    const twice = await memory.plan(genCtx(files, EXAMPLE_CONFIG));
    expect(twice.id).toBe(again.id);
  });

  test("an existing thread and evidence file are left exactly as they are", async () => {
    const files: Files = {
      "CLAUDE.md": "# Demo\n",
      "threads/thr-001/index.md": "---\nid: thr-001\nstatus: closed\n---\n\n## Question\n\nQ?\n",
      "threads/thr-001/evidence/E-001.md": "my own evidence\n",
    };
    const plan = await memory.plan(genCtx(files));
    const byPath = Object.fromEntries(plan.changes.map((c) => [c.path, c]));
    expect(byPath["threads/thr-001/index.md"]?.after).toBe(files["threads/thr-001/index.md"]);
    expect(byPath["threads/thr-001/evidence/E-001.md"]?.after).toBe("my own evidence\n");
    expect(byPath["threads/index.md"]?.after).toContain("| thr-001 | closed | Q? |");
  });

  test("the index keeps rows whose files exist and drops rows whose files are gone", async () => {
    const first = await built();
    const kept = "| thr-002 | closed | Other question | none | threads/thr-002/index.md |";
    const gone = "| thr-003 | active | Deleted | none | threads/thr-003/index.md |";
    const seedRow = "| thr-001 | active | Edited by an agent | next | threads/thr-001/index.md |";
    const index = file(first, "threads/index.md").replace(
      /\| thr-001 .*\n/,
      `${seedRow}\n${kept}\n${gone}\n`,
    );
    const files = { ...first, "threads/index.md": index, "threads/thr-002/index.md": "# t2\n" };
    const after = file(await applied(files), "threads/index.md");
    expect(after).toContain(seedRow);
    expect(after).toContain(kept);
    expect(after).not.toContain("thr-003");
    expect(after.indexOf(seedRow)).toBeLessThan(after.indexOf(kept));
  });

  test("a table cell with a pipe is escaped so the row keeps five cells", async () => {
    const entry = { seed: { question: "Is a | b reachable?" } };
    const files = await built(entry);
    expect(file(files, "threads/index.md")).toContain("Is a \\| b reachable?");
    const again = await memory.plan(genCtx(files, entry));
    expect(again.changes.every((c) => c.after === c.before)).toBe(true);
  });
});

async function applied(files: Files): Promise<Files> {
  const next = { ...files };
  const plan = await memory.plan(genCtx(files));
  for (const change of plan.changes) next[change.path] = change.after;
  return next;
}

describe("memory.missing", () => {
  test("names the config when there is no entry", async () => {
    const parts = await memory.missing(unconfigured({}));
    expect(parts).toEqual([
      'components["memory"] in the target config (not set; add it on the Generate tab)',
    ]);
  });

  test("lists the block and every file in an empty repo", async () => {
    expect(await memory.missing(genCtx({}))).toEqual([
      "CLAUDE.md (no memory marker block)",
      "threads/index.md",
      "threads/thr-001/index.md",
      "threads/thr-001/evidence/E-001.md",
    ]);
  });

  test("is empty once the plan is applied", async () => {
    expect(await memory.missing(genCtx(await built()))).toEqual([]);
  });

  test("names a missing seed thread and a malformed marker block", async () => {
    const files = await built();
    delete files["threads/thr-001/index.md"];
    files["CLAUDE.md"] = "<!-- harness-studio:memory -->\nno close\n";
    const parts = await memory.missing(genCtx(files));
    expect(parts[0]).toMatch(/^CLAUDE\.md \(.*fix the markers by hand\)$/);
    expect(parts).toContain("threads/thr-001/index.md");
    expect(parts).not.toContain("threads/index.md");
  });
});

describe("memory.evaluate: retrieval", () => {
  test("is established when the stream shows the evidence Read and the answer has the value", async () => {
    const calls: AgentRunRequest[] = [];
    const { record, written, calls: seen } = await run((_w, nonce) => goodAnswer(nonce), {}, calls);
    expect(record.state).toBe("established");
    expect(record.gap).toBeNull();
    expect(record.targetRevision).toBe(SHA);
    expect(record.ranAt).toBe(NOW.toISOString());
    expect(record.openQuestions.join(" ")).toMatch(/unprompted/);
    expect(record.limit).toMatch(/names the index in its prompt/);
    const req = seen[0];
    expect(req).toMatchObject({
      purpose: "memory-check",
      taskType: "harness-check",
      model: "haiku",
      maxBudgetUsd: 0.3,
      tools: ["Read", "Glob", "Grep"],
      permissionMode: "dontAsk",
      restricted: true,
      cwd: studioPath,
      addDirs: [repoPath],
      workDir: join(studioPath, ".work"),
    });
    expect(req?.prompt).toContain(`\`${CANARY_INDEX}\``);
    expect(req?.prompt).toContain("thr-check-harness-studio");
    expect(req?.prompt).not.toMatch(NONCE_PATTERN);
    expect(req?.jsonSchema).toMatchObject({ required: ["tested", "observed", "source_path"] });
    const check = JSON.parse(file(written, "memory/check.json")) as Record<string, unknown>;
    expect(check["nonce"]).toBe(nonceOf(written));
    expect(check["prompt"]).toBe(req?.prompt);
    expect(check["structuredOutput"]).toMatchObject({ observed: nonceOf(written) });
    expect(JSON.stringify(check["toolCalls"])).toContain(CANARY_EVIDENCE);
    expect(record.evidencePaths).toContain(join(studioPath, ".work", "memory/check.json"));
    expect(record.evidencePaths.some((p) => p.includes("agent-runs"))).toBe(true);
  });

  test("the nonce is fresh on every run and appears only in the canary evidence", async () => {
    const a = await run((_w, nonce) => goodAnswer(nonce));
    const b = await run((_w, nonce) => goodAnswer(nonce));
    expect(nonceOf(a.written)).not.toBe(nonceOf(b.written));
    const nonce = nonceOf(a.written);
    for (const [rel, content] of Object.entries(a.written)) {
      if (rel !== CANARY.evidence && rel !== "memory/check.json") {
        expect(content).not.toContain(nonce);
      }
    }
  });

  test("the canary index mirrors the real index and points at the canary thread", async () => {
    const { written, files } = await run((_w, nonce) => goodAnswer(nonce));
    const canary = file(written, CANARY.index);
    for (const line of file(files, "threads/index.md").split("\n")) {
      if (line !== "") expect(canary).toContain(line);
    }
    expect(canary).toMatch(
      /\| thr-check-harness-studio \| active \|.*\| \.work\/memory\/thr-check\/index\.md \|/,
    );
    expect(file(written, CANARY.thread)).toContain("evidence/E-check.md");
  });
});

describe("memory.evaluate: verdicts", () => {
  test("fails when the agent answered without reading the evidence file", async () => {
    const { record } = await run((_w, nonce) => ({
      toolCalls: [],
      structuredOutput: { tested: "x", observed: nonce, source_path: CANARY_EVIDENCE },
    }));
    expect(record.state).toBe("failed");
    expect(record.gap).toMatch(/no Read of .*E-check\.md/);
  });

  test("fails when only another file was read", async () => {
    const { record } = await run((_w, nonce) => ({
      toolCalls: [{ name: "Read", input: { file_path: join(studioPath, CANARY_INDEX) } }],
      structuredOutput: { tested: "x", observed: nonce, source_path: CANARY_EVIDENCE },
    }));
    expect(record.state).toBe("failed");
  });

  test("fails when the answer carries the wrong value", async () => {
    const { record } = await run(() => ({
      toolCalls: [evidenceRead],
      structuredOutput: {
        tested: "x",
        observed: "harness-studio-nonce-000000000000",
        source_path: CANARY_EVIDENCE,
      },
    }));
    expect(record.state).toBe("failed");
    expect(record.gap).toMatch(/does not contain the value/);
  });

  test("fails when source_path names a different file", async () => {
    const { record } = await run((_w, nonce) => goodAnswer(nonce, "threads/thr-001/index.md"));
    expect(record.state).toBe("failed");
    expect(record.gap).toMatch(/source_path "threads\/thr-001\/index\.md"/);
  });

  test("is not established when the budget is exceeded, naming it", async () => {
    const { record } = await run(() => ({ outcome: "budget-exceeded", toolCalls: [evidenceRead] }));
    expect(record.state).toBe("not-established");
    expect(record.gap).toMatch(/exceeded its \$0\.30 budget/);
  });

  test("is not established when the run times out", async () => {
    const { record } = await run(() => ({ outcome: "timeout" }));
    expect(record.state).toBe("not-established");
    expect(record.gap).toMatch(/outcome timeout/);
  });

  test("is not established when the run returns no structured answer", async () => {
    const { record } = await run(() => ({ toolCalls: [evidenceRead] }));
    expect(record.state).toBe("not-established");
    expect(record.gap).toMatch(/without the structured answer/);
  });

  test("is not established when a canary file cannot be written", async () => {
    const files = await built();
    const w = world(files, fakeHost({}));
    const ctx: EvalCtx = {
      ...w.ctx,
      writeWorkFile: async () => {
        throw new Error("refusing to write through a symlink");
      },
    };
    const record = await memory.evaluate(ctx);
    expect(record.state).toBe("not-established");
    expect(record.gap).toMatch(/could not write \.work\/memory\/thr-check\/evidence.*symlink/);
  });
});

describe("memory.evaluate: discovery and preconditions", () => {
  test("is not established, with the discovery facts, when Claude is unavailable", async () => {
    const files = await built();
    const w = world(files, unavailableHost("claude is not installed"));
    const record = await memory.evaluate(w.ctx);
    expect(record.state).toBe("not-established");
    expect(record.gap).toMatch(/Claude Code is unavailable \(claude is not installed\)/);
    expect(record.observed.join("\n")).toContain("lists thr-001");
    expect(Object.keys(w.written)).toEqual([]);
  });

  test("is not established when the component is not built", async () => {
    const w = world({ "CLAUDE.md": "# Demo\n" }, unavailableHost());
    const record = await memory.evaluate(w.ctx);
    expect(record.state).toBe("not-established");
    expect(record.gap).toMatch(/component not built: .*threads\/index\.md/);
  });

  test("is not established without a config entry", async () => {
    const w = world({}, unavailableHost());
    const record = await memory.evaluate({ ...w.ctx, cfg: cfgWith(undefined) });
    expect(record.state).toBe("not-established");
    expect(record.gap).toMatch(/component not built: components\["memory"\]/);
  });

  test("fails when the instruction block differs from what plan generates", async () => {
    const files = await built();
    files["CLAUDE.md"] = file(files, "CLAUDE.md").replace("read `threads/index.md`", "skim it");
    const w = world(files, fakeHost({}));
    const record = await memory.evaluate(w.ctx);
    expect(record.state).toBe("failed");
    expect(record.gap).toMatch(/drifted from the generated Memory block/);
    expect(Object.keys(w.written)).toEqual([]);
  });

  test("fails when the index does not list thr-001", async () => {
    const files = await built();
    files["threads/index.md"] = file(files, "threads/index.md").replace(/\| thr-001 .*\n/, "");
    const w = world(files, fakeHost({}));
    const record = await memory.evaluate(w.ctx);
    expect(record.state).toBe("failed");
    expect(record.gap).toMatch(/does not list thr-001/);
  });

  test("writes the canary files and the check record under .work/memory", async () => {
    const { record, written } = await run((_w, nonce) => goodAnswer(nonce));
    expect(record.component).toBe("memory");
    expect(Object.keys(written).sort()).toEqual(
      [CANARY.evidence, CANARY.index, CANARY.thread, "memory/check.json"].sort(),
    );
  });

  test("runs from the studio folder, says so in the limit, and leaves the files alone", async () => {
    const files = await built();
    const before = JSON.stringify(files);
    const calls: AgentRunRequest[] = [];
    const w = world(
      files,
      fakeHost(() => goodAnswer(nonceOf(w.written)), calls),
    );
    const record = await memory.evaluate(w.ctx);
    expect(record.state).toBe("established");
    expect(calls[0]).toMatchObject({ cwd: studioPath, addDirs: [repoPath] });
    expect(record.limit).toMatch(/\. Proved from .*_studio with the repo added; start Claude Code/);
    expect(JSON.stringify(files)).toBe(before);
  });
});
