import { existsSync } from "node:fs";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { BadRequestError, NotFoundError } from "@/lib/api/errors";
import { createHandlers, createProductionDeps, type HandlerDeps } from "@/lib/api/handlers";
import { targetView } from "@/lib/api/views";
import type { TargetConfig } from "@/lib/config/target-config";
import { defaultRunner } from "@/lib/evidence/git";
import { waitForJob } from "@/lib/jobs/job-runner";
import { cloneDir } from "@/lib/settings-proposal/code-graph/clone";
import {
  fakeGitnexus,
  writeFakeIndex,
  type FakeGitnexusOptions,
} from "@/lib/settings-proposal/code-graph/fake-gitnexus";
import { CODE_GRAPH_JOB_KIND, codeGraphBusy } from "@/lib/settings-proposal/code-graph/run";

const OK = { ok: true } as const;
const CLAUDE = "# demo\n\nhouse rules\n";

let store: string;
let repo: string;
let studio: string;

function config(): TargetConfig {
  return {
    id: "demo",
    repoPath: repo,
    studioPath: studio,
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

function makeDeps(opts: FakeGitnexusOptions = {}) {
  const fake = fakeGitnexus(opts);
  const deps: HandlerDeps = {
    ...createProductionDeps(store),
    run: fake.run,
    claudeAvailability: async () => ({ available: true, version: "fake", reason: null }),
  };
  return { deps, spawns: fake.spawns };
}

async function git(...args: string[]): Promise<string> {
  const result = await defaultRunner("git", ["-C", repo, ...args]);
  if (result.code !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

beforeEach(async () => {
  store = await mkdtemp(join(tmpdir(), "hs-code-graph-store-"));
  repo = await realpath(await mkdtemp(join(tmpdir(), "hs-code-graph-repo-")));
  studio = `${repo}_studio`;
  await git("init", "-q");
  await writeFile(join(repo, "CLAUDE.md"), CLAUDE, "utf8");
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

describe("handleCodeGraph", () => {
  test("runs the index job in the studio clone and leaves the repo clean", async () => {
    const exclude = await readFile(join(repo, ".git", "info", "exclude"), "utf8");
    const { deps, spawns } = makeDeps({ stats: { nodes: 42, processes: 3 } });
    const res = await createHandlers(deps).handleCodeGraph({ targetId: "demo" }, OK);
    if ("refused" in res) throw new Error(res.reason);
    expect(res.detail).toBe(`${CODE_GRAPH_JOB_KIND} job ${res.jobId} running`);
    const job = await waitForJob(res.jobId);
    expect(job.kind).toBe("code-graph-index");
    expect(job.state).toBe("done");
    const clone = cloneDir(config());
    expect(job.events.map((e) => e.message)).toEqual([
      "indexing the code graph (first time)",
      `cloning the repo into ${clone} (shared objects, no copy)`,
      expect.stringMatching(/^indexed: 42 symbols, 3 flows in /),
    ]);
    expect(spawns.map((s) => s.args.slice(1))).toEqual([["analyze", "--index-only"]]);
    expect(spawns[0]?.opts?.cwd).toBe(clone);
    expect(existsSync(join(clone, ".gitnexus", "meta.json"))).toBe(true);
    expect(existsSync(join(repo, ".gitnexus"))).toBe(false);
    expect(await readFile(join(repo, "CLAUDE.md"), "utf8")).toBe(CLAUDE);
    expect(await git("status", "--porcelain", "--untracked-files=all")).toBe("");
    expect(await readFile(join(repo, ".git", "info", "exclude"), "utf8")).toBe(exclude);
    expect(codeGraphBusy(deps, "demo")).toBeUndefined();
    const view = await targetView(deps, "demo");
    expect(view.codeGraph).toMatchObject({
      status: "current",
      indexedCommit: await git("rev-parse", "HEAD"),
      nodes: 42,
      processes: 3,
    });
  });

  test("refuses a second job while one is running", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { deps } = makeDeps({ gate });
    const handlers = createHandlers(deps);
    const first = await handlers.handleCodeGraph({ targetId: "demo" }, OK);
    if ("refused" in first) throw new Error(first.reason);
    expect(codeGraphBusy(deps, "demo")).toBe(first.jobId);
    expect(await handlers.handleCodeGraph({ targetId: "demo" }, OK)).toEqual({
      refused: "demo",
      reason: `code graph job ${first.jobId} is still running; wait for it to finish`,
    });
    release();
    expect((await waitForJob(first.jobId)).state).toBe("done");
    const third = await handlers.handleCodeGraph({ targetId: "demo" }, OK);
    expect(third).toMatchObject({ detail: expect.stringMatching(/running$/) });
    if (!("refused" in third)) await waitForJob(third.jobId);
  });

  test("ends the job in error when analyze fails, with the repo untouched", async () => {
    const analyze = { code: 1, stdout: "", stderr: "Error: no grammar\n" };
    const { deps } = makeDeps({ analyze, writeMeta: false });
    const res = await createHandlers(deps).handleCodeGraph({ targetId: "demo" }, OK);
    if ("refused" in res) throw new Error(res.reason);
    const job = await waitForJob(res.jobId);
    expect(job.state).toBe("error");
    expect(job.error).toBe("gitnexus analyze exited 1: Error: no grammar");
    expect(await readFile(join(repo, "CLAUDE.md"), "utf8")).toBe(CLAUDE);
    expect((await targetView(deps, "demo")).codeGraph.status).toBe("missing");
  });

  test("refuses an unauthorized caller, rejects a bad body and an unknown target", async () => {
    const handlers = createHandlers(makeDeps().deps);
    expect(
      await handlers.handleCodeGraph({ targetId: "demo" }, { ok: false, reason: "no token" }),
    ).toEqual({ refused: "unauthorized", reason: "no token" });
    await expect(handlers.handleCodeGraph({ targetId: "Not A Slug" }, OK)).rejects.toThrow(
      BadRequestError,
    );
    await expect(handlers.handleCodeGraph({}, OK)).rejects.toThrow("code-graph");
    await expect(handlers.handleCodeGraph({ targetId: "nope" }, OK)).rejects.toThrow(NotFoundError);
  });
});

describe("TargetView.codeGraph", () => {
  test("reflects missing, stale and current", async () => {
    const { deps } = makeDeps();
    expect((await targetView(deps, "demo")).codeGraph).toMatchObject({
      status: "missing",
      indexedCommit: null,
      reason: null,
    });
    await writeFakeIndex(config(), { nodes: 5, processes: 1 }, "f".repeat(40));
    const head = await git("rev-parse", "HEAD");
    expect((await targetView(deps, "demo")).codeGraph).toMatchObject({
      status: "stale",
      indexedCommit: "f".repeat(40),
      headCommit: head,
    });
    await writeFakeIndex(config(), { nodes: 5, processes: 1 });
    expect((await targetView(deps, "demo")).codeGraph).toMatchObject({
      status: "current",
      indexedCommit: head,
      indexedAt: "2026-10-28T12:00:00.000Z",
      nodes: 5,
      processes: 1,
    });
  });
});
