import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { assertNoSymlinkParts, readRepoFile } from "@/lib/api/repo-fs";
import type { TargetConfig } from "@/lib/config/target-config";
import { defaultRunner } from "@/lib/evidence/git";
import { startJob, waitForJob } from "@/lib/jobs/job-runner";
import { cloneDir } from "@/lib/settings-proposal/code-graph/clone";
import {
  fakeGitnexus,
  writeFakeIndex,
  type FakeGitnexusOptions,
} from "@/lib/settings-proposal/code-graph/fake-gitnexus";
import {
  ANALYZE_TIMEOUT_MS,
  ensureCodeGraph,
  indexJob,
  type GraphIo,
} from "@/lib/settings-proposal/code-graph/index-job";

const CLAUDE = "# Rules\n\nRead before editing.\n";
const IGNORE = "node_modules\n.env\n";
const EXCLUDE = "*.log\n";
const IDENTITY = ["-c", "user.name=t", "-c", "user.email=t@x", "-c", "commit.gpgsign=false"];

let repo: string;
let studio: string;
let cfg: TargetConfig;
let events: string[];

const emit = (message: string) => {
  events.push(message);
};

function ioWith(opts: FakeGitnexusOptions = {}) {
  const fake = fakeGitnexus(opts);
  const io: GraphIo = { run: fake.run, readRepoFile, assertNoSymlinkParts };
  return { io, spawns: fake.spawns };
}

async function git(...args: string[]): Promise<string> {
  const result = await defaultRunner("git", ["-C", repo, ...args]);
  if (result.code !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

async function read(rel: string): Promise<string | null> {
  try {
    return await readFile(join(repo, rel), "utf8");
  } catch {
    return null;
  }
}

/** The repo exactly as it was: no change, no untracked file, no exclude edit, no index. */
async function expectRepoUntouched(): Promise<void> {
  expect(await git("status", "--porcelain", "--untracked-files=all")).toBe("");
  expect(await read("CLAUDE.md")).toBe(CLAUDE);
  expect(await read(".gitignore")).toBe(IGNORE);
  expect(await read("AGENTS.md")).toBeNull();
  expect(await read(".git/info/exclude")).toBe(EXCLUDE);
  expect(existsSync(join(repo, ".gitnexus"))).toBe(false);
}

beforeEach(async () => {
  repo = await realpath(await mkdtemp(join(tmpdir(), "code-graph-index-")));
  studio = `${repo}_studio`;
  await mkdir(studio);
  events = [];
  cfg = {
    id: "demo",
    repoPath: repo,
    studioPath: studio,
    usage: "run-from-studio",
    label: "Demo",
    task: "find flaws",
    agentInstructionFile: "CLAUDE.md",
    hooksFile: ".claude/settings.json",
    orchestration: { adapter: "no-runtime", handle: {} },
    readiness: [],
    commandAllowlist: [],
    containerEngine: "docker",
  };
  await git("init", "-q");
  await writeFile(join(repo, "CLAUDE.md"), CLAUDE, "utf8");
  await writeFile(join(repo, ".gitignore"), IGNORE, "utf8");
  await writeFile(join(repo, ".git", "info", "exclude"), EXCLUDE, "utf8");
  await mkdir(join(repo, "src"));
  await writeFile(join(repo, "src", "a.ts"), "export const a = 1;\n", "utf8");
  await git("add", "-A");
  await git(...IDENTITY, "commit", "-qm", "init");
});

afterEach(async () => {
  await rm(repo, { recursive: true, force: true });
  await rm(studio, { recursive: true, force: true });
});

describe("ensureCodeGraph first run", () => {
  test("clones with shared objects, then runs analyze --index-only in the clone", async () => {
    const { io, spawns } = ioWith();
    const clone = cloneDir(cfg);
    const result = await ensureCodeGraph(io, cfg, emit);
    expect(result).toMatchObject({ ok: true, indexed: true });
    expect(spawns).toHaveLength(1);
    const [spawn] = spawns;
    expect(spawn?.cmd).toBe(process.execPath);
    expect(spawn?.args[0]).toMatch(/\/dist\/cli\/index\.js$/);
    expect(spawn?.args.slice(1)).toEqual(["analyze", "--index-only"]);
    expect(spawn?.opts).toEqual({ cwd: clone, timeoutMs: ANALYZE_TIMEOUT_MS });
    expect(ANALYZE_TIMEOUT_MS).toBe(600_000);
    const alternates = await readFile(join(clone, ".git", "objects", "info", "alternates"), "utf8");
    expect(alternates.trim()).toBe(join(repo, ".git", "objects"));
    expect(existsSync(join(clone, ".gitnexus", "meta.json"))).toBe(true);
  });

  test("leaves the repo untouched and records the repo's HEAD", async () => {
    const { io } = ioWith();
    const result = await ensureCodeGraph(io, cfg, emit);
    if (!result.ok) throw new Error(result.reason);
    await expectRepoUntouched();
    expect(result.meta.lastCommit).toBe(await git("rev-parse", "HEAD"));
    expect(events).toEqual([
      "indexing the code graph (first time)",
      `cloning the repo into ${cloneDir(cfg)} (shared objects, no copy)`,
      expect.stringMatching(/^indexed: 10 symbols, 2 flows in \d+(\.\d)?s$/),
    ]);
  });

  test("refuses a symlinked .code-graph before spawning anything", async () => {
    const outside = await mkdtemp(join(tmpdir(), "code-graph-outside-"));
    try {
      await symlink(outside, join(studio, ".code-graph"));
      const { io, spawns } = ioWith();
      const result = await ensureCodeGraph(io, cfg, emit);
      expect(result).toEqual({
        ok: false,
        reason: expect.stringContaining(".code-graph is a symlink"),
      });
      expect(spawns).toEqual([]);
      expect(existsSync(join(outside, ".git"))).toBe(false);
      expect(existsSync(join(outside, "src"))).toBe(false);
      await expectRepoUntouched();
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  test("refuses a repo with no commits without spawning", async () => {
    const empty = await realpath(await mkdtemp(join(tmpdir(), "code-graph-empty-")));
    try {
      await defaultRunner("git", ["-C", empty, "init", "-q"]);
      const { io, spawns } = ioWith();
      const result = await ensureCodeGraph(io, { ...cfg, repoPath: empty }, emit);
      expect(result).toMatchObject({
        ok: false,
        reason: expect.stringContaining("no HEAD commit"),
      });
      expect(spawns).toEqual([]);
      expect(existsSync(join(studio, ".code-graph"))).toBe(false);
    } finally {
      await rm(empty, { recursive: true, force: true });
    }
  });
});

describe("ensureCodeGraph with an existing index", () => {
  test("does not spawn when the record names HEAD", async () => {
    await writeFakeIndex(cfg, { nodes: 7, processes: 1 });
    const { io, spawns } = ioWith();
    const result = await ensureCodeGraph(io, cfg, emit);
    expect(result).toMatchObject({ ok: true, indexed: false, meta: { stats: { nodes: 7 } } });
    expect(spawns).toEqual([]);
    expect(events).toEqual([]);
  });

  test("updates the clone and reindexes after a new commit in the repo", async () => {
    const { io, spawns } = ioWith();
    const first = await ensureCodeGraph(io, cfg, emit);
    if (!first.ok) throw new Error(first.reason);
    await writeFile(join(repo, "src", "b.ts"), "export const b = 2;\n", "utf8");
    await git("add", "-A");
    await git(...IDENTITY, "commit", "-qm", "b");
    const head = await git("rev-parse", "HEAD");
    events = [];
    const second = await ensureCodeGraph(io, cfg, emit);
    expect(second).toMatchObject({ ok: true, indexed: true, meta: { lastCommit: head } });
    expect(spawns).toHaveLength(2);
    expect(events).toEqual([
      `indexing the code graph (stale: indexed ${first.meta.lastCommit.slice(0, 7)}, ` +
        `HEAD ${head.slice(0, 7)})`,
      `updating the clone to ${head.slice(0, 7)}`,
      expect.stringMatching(/^indexed: /),
    ]);
    expect(await readFile(join(cloneDir(cfg), "src", "b.ts"), "utf8")).toBe(
      "export const b = 2;\n",
    );
    await expectRepoUntouched();
  });

  test("spawns when the record names another commit and says so", async () => {
    const { io, spawns } = ioWith();
    expect((await ensureCodeGraph(io, cfg, emit)).ok).toBe(true);
    const stale = "0123456789".repeat(4);
    await writeFakeIndex(cfg, { nodes: 7, processes: 1 }, stale);
    const head = await git("rev-parse", "HEAD");
    events = [];
    const result = await ensureCodeGraph(io, cfg, emit);
    expect(result).toMatchObject({ ok: true, indexed: true, meta: { lastCommit: head } });
    expect(spawns).toHaveLength(2);
    expect(events[0]).toBe(
      `indexing the code graph (stale: indexed 0123456, HEAD ${head.slice(0, 7)})`,
    );
  });

  test("spawns when the record is unusable and names why", async () => {
    const { io, spawns } = ioWith();
    expect((await ensureCodeGraph(io, cfg, emit)).ok).toBe(true);
    await writeFile(join(cloneDir(cfg), ".gitnexus", "meta.json"), "not json", "utf8");
    events = [];
    const result = await ensureCodeGraph(io, cfg, emit);
    expect(result).toMatchObject({ ok: true, indexed: true });
    expect(spawns).toHaveLength(2);
    expect(events[0]).toBe(
      "indexing the code graph (the existing index record is unusable: " +
        ".code-graph/src/.gitnexus/meta.json is not valid JSON)",
    );
  });
});

describe("ensureCodeGraph failures", () => {
  test("reports the first stderr line and leaves the repo untouched", async () => {
    const analyze = { code: 1, stdout: "", stderr: "\nError: grammar failed to load\nat x\n" };
    const { io } = ioWith({ analyze, writeMeta: false });
    const result = await ensureCodeGraph(io, cfg, emit);
    expect(result).toEqual({
      ok: false,
      reason: "gitnexus analyze exited 1: Error: grammar failed to load",
    });
    await expectRepoUntouched();
    expect(events.at(-1)).toBe("gitnexus analyze exited 1: Error: grammar failed to load");
  });

  test("falls back to the last stdout line when stderr is empty", async () => {
    const analyze = {
      code: 1,
      stdout: "  GitNexus Analyzer\n  Not a git repository: /x\n",
      stderr: "",
    };
    const { io } = ioWith({ analyze, writeMeta: false });
    expect(await ensureCodeGraph(io, cfg, emit)).toEqual({
      ok: false,
      reason: "gitnexus analyze exited 1: Not a git repository: /x",
    });
  });

  test("reports a timeout with the runner's note", async () => {
    const analyze = { code: 124, stdout: "", stderr: "[runner] timed out after 600000ms\n" };
    const { io } = ioWith({ analyze, writeMeta: false });
    expect(await ensureCodeGraph(io, cfg, emit)).toEqual({
      ok: false,
      reason: "gitnexus analyze timed out after 600000ms",
    });
  });

  test("reports a run that exited 0 without writing a record", async () => {
    const { io } = ioWith({ writeMeta: false });
    expect(await ensureCodeGraph(io, cfg, emit)).toEqual({
      ok: false,
      reason: "gitnexus analyze exited 0 but left no usable index record",
    });
  });

  test("reports a failed clone without spawning analyze", async () => {
    await mkdir(cloneDir(cfg), { recursive: true });
    await writeFile(join(cloneDir(cfg), "stray.txt"), "not a clone", "utf8");
    const { io, spawns } = ioWith();
    const result = await ensureCodeGraph(io, cfg, emit);
    expect(result).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/^git clone exited \d+: fatal: destination path /),
    });
    expect(spawns).toEqual([]);
    expect(events.at(-1)).toMatch(/^git clone exited/);
  });
});

describe("indexJob", () => {
  test("ends done after indexing and reports a current index without spawning", async () => {
    const { io, spawns } = ioWith();
    const workDir = join(studio, ".work");
    await mkdir(workDir);
    const first = await waitForJob(startJob(workDir, "code-graph-index", indexJob(io, cfg)).id);
    expect(first.state).toBe("done");
    expect(first.events.map((e) => e.message)[0]).toBe("indexing the code graph (first time)");
    const second = await waitForJob(startJob(workDir, "code-graph-index", indexJob(io, cfg)).id);
    expect(second.state).toBe("done");
    expect(second.events.map((e) => e.message)).toEqual([
      expect.stringMatching(/^code graph is current at [0-9a-f]{7}: 10 symbols, 2 flows$/),
    ]);
    expect(spawns).toHaveLength(1);
  });

  test("ends in error with the reason when analyze fails", async () => {
    const analyze = { code: 2, stdout: "", stderr: "boom\n" };
    const { io } = ioWith({ analyze, writeMeta: false });
    const workDir = join(studio, ".work");
    await mkdir(workDir);
    const job = await waitForJob(startJob(workDir, "code-graph-index", indexJob(io, cfg)).id);
    expect(job.state).toBe("error");
    expect(job.error).toBe("gitnexus analyze exited 2: boom");
  });
});
