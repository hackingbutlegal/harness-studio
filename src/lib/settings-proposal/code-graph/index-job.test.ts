import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  assertNoSymlinkParts,
  readRepoFile,
  removeRepoFile,
  writeRepoFile,
} from "@/lib/api/repo-fs";
import type { TargetConfig } from "@/lib/config/target-config";
import { defaultRunner } from "@/lib/evidence/git";
import { startJob, waitForJob } from "@/lib/jobs/job-runner";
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

let repo: string;
let cfg: TargetConfig;
let events: string[];

const emit = (message: string) => {
  events.push(message);
};

function ioWith(opts: FakeGitnexusOptions = {}) {
  const fake = fakeGitnexus(opts);
  const io: GraphIo = {
    run: fake.run,
    readRepoFile,
    writeRepoFile,
    removeRepoFile,
    assertNoSymlinkParts,
  };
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

async function exclude(): Promise<string> {
  return (await read(".git/info/exclude")) ?? "";
}

beforeEach(async () => {
  repo = await realpath(await mkdtemp(join(tmpdir(), "code-graph-index-")));
  events = [];
  cfg = {
    id: "demo",
    repoPath: repo,
    studioPath: `${repo}_studio`,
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
  await mkdir(join(repo, "src"));
  await writeFile(join(repo, "src", "a.ts"), "export const a = 1;\n", "utf8");
  await git("add", "-A");
  const identity = ["-c", "user.name=t", "-c", "user.email=t@x", "-c", "commit.gpgsign=false"];
  await git(...identity, "commit", "-qm", "init");
});

afterEach(async () => {
  await rm(repo, { recursive: true, force: true });
});

describe("ensureCodeGraph first run", () => {
  test("spawns the pinned CLI with analyze --index-only in the repo", async () => {
    const { io, spawns } = ioWith();
    const result = await ensureCodeGraph(io, cfg, emit);
    expect(result).toMatchObject({ ok: true, indexed: true });
    expect(spawns).toHaveLength(1);
    const [spawn] = spawns;
    expect(spawn?.cmd).toBe(process.execPath);
    expect(spawn?.args[0]).toMatch(/\/dist\/cli\/index\.js$/);
    expect(spawn?.args.slice(1)).toEqual(["analyze", "--index-only"]);
    expect(spawn?.opts).toEqual({ cwd: repo, timeoutMs: ANALYZE_TIMEOUT_MS });
    expect(ANALYZE_TIMEOUT_MS).toBe(600_000);
  });

  test("restores CLAUDE.md and .gitignore byte for byte and removes the AGENTS.md it created", async () => {
    const { io } = ioWith();
    const before = await stat(join(repo, "CLAUDE.md"));
    const result = await ensureCodeGraph(io, cfg, emit);
    if (!result.ok) throw new Error(result.reason);
    expect(await read("CLAUDE.md")).toBe(CLAUDE);
    expect(await read(".gitignore")).toBe(IGNORE);
    expect(await read("AGENTS.md")).toBeNull();
    expect((await stat(join(repo, "CLAUDE.md"))).mode).toBe(before.mode);
    expect(await git("status", "--porcelain")).toBe("");
    expect(result.meta.lastCommit).toBe(await git("rev-parse", "HEAD"));
    expect(events).toEqual([
      "indexing the code graph (first time)",
      "restored AGENTS.md",
      "restored CLAUDE.md",
      "restored .gitignore",
      expect.stringMatching(/^indexed: 10 symbols, 2 flows in \d+(\.\d)?s$/),
    ]);
  });

  test("adds .gitnexus/ to .git/info/exclude once", async () => {
    const { io } = ioWith();
    await writeFile(join(repo, ".git", "info", "exclude"), "*.log", "utf8");
    await ensureCodeGraph(io, cfg, emit);
    expect(await exclude()).toBe("*.log\n.gitnexus/\n");
    await writeFakeIndex(repo, undefined, "c".repeat(40));
    await ensureCodeGraph(io, cfg, emit);
    expect(await exclude()).toBe("*.log\n.gitnexus/\n");
  });

  test("keeps a missing CLAUDE.md missing", async () => {
    await rm(join(repo, "CLAUDE.md"));
    const { io } = ioWith();
    const result = await ensureCodeGraph(io, cfg, emit);
    expect(result.ok).toBe(true);
    expect(await read("CLAUDE.md")).toBeNull();
    expect(events).toContain("restored CLAUDE.md");
  });

  test("refuses a symlinked guarded file before spawning anything", async () => {
    const outside = await mkdtemp(join(tmpdir(), "code-graph-outside-"));
    try {
      await writeFile(join(outside, "AGENTS.md"), "precious\n", "utf8");
      await symlink(join(outside, "AGENTS.md"), join(repo, "AGENTS.md"));
      const { io, spawns } = ioWith();
      await expect(ensureCodeGraph(io, cfg, emit)).rejects.toThrow("AGENTS.md is a symlink");
      expect(spawns).toEqual([]);
      expect(await readFile(join(outside, "AGENTS.md"), "utf8")).toBe("precious\n");
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
});

describe("ensureCodeGraph with an existing index", () => {
  test("does not spawn when the record names HEAD", async () => {
    await writeFakeIndex(repo, { nodes: 7, processes: 1 });
    const { io, spawns } = ioWith();
    const result = await ensureCodeGraph(io, cfg, emit);
    expect(result).toMatchObject({ ok: true, indexed: false, meta: { stats: { nodes: 7 } } });
    expect(spawns).toEqual([]);
    expect(events).toEqual([]);
  });

  test("spawns when the record names another commit and says so", async () => {
    const stale = "0123456789".repeat(4);
    await writeFakeIndex(repo, { nodes: 7, processes: 1 }, stale);
    const head = await git("rev-parse", "HEAD");
    const { io, spawns } = ioWith();
    const result = await ensureCodeGraph(io, cfg, emit);
    expect(result).toMatchObject({ ok: true, indexed: true, meta: { lastCommit: head } });
    expect(spawns).toHaveLength(1);
    expect(events[0]).toBe(
      `indexing the code graph (stale: indexed 0123456, HEAD ${head.slice(0, 7)})`,
    );
  });

  test("spawns when the record is unusable and names why", async () => {
    await mkdir(join(repo, ".gitnexus"));
    await writeFile(join(repo, ".gitnexus", "meta.json"), "not json", "utf8");
    const { io, spawns } = ioWith();
    expect((await ensureCodeGraph(io, cfg, emit)).ok).toBe(true);
    expect(spawns).toHaveLength(1);
    expect(events[0]).toBe(
      "indexing the code graph (the existing index record is unusable: " +
        ".gitnexus/meta.json is not valid JSON)",
    );
  });
});

describe("ensureCodeGraph failures", () => {
  test("reports the first stderr line and still restores the files", async () => {
    const analyze = { code: 1, stdout: "", stderr: "\nError: grammar failed to load\nat x\n" };
    const { io } = ioWith({ analyze, writeMeta: false });
    const result = await ensureCodeGraph(io, cfg, emit);
    expect(result).toEqual({
      ok: false,
      reason: "gitnexus analyze exited 1: Error: grammar failed to load",
    });
    expect(await read("CLAUDE.md")).toBe(CLAUDE);
    expect(await read(".gitignore")).toBe(IGNORE);
    expect(await read("AGENTS.md")).toBeNull();
    expect(await exclude()).toContain(".gitnexus/\n");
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
    expect(await read("CLAUDE.md")).toBe(CLAUDE);
  });

  test("reports a run that exited 0 without writing a record", async () => {
    const { io } = ioWith({ writeMeta: false });
    expect(await ensureCodeGraph(io, cfg, emit)).toEqual({
      ok: false,
      reason: "gitnexus analyze exited 0 but left no usable index record",
    });
  });
});

describe("indexJob", () => {
  test("ends done after indexing and reports a current index without spawning", async () => {
    const { io, spawns } = ioWith();
    const workDir = join(repo, ".work");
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
    const workDir = join(repo, ".work");
    await mkdir(workDir);
    const job = await waitForJob(startJob(workDir, "code-graph-index", indexJob(io, cfg)).id);
    expect(job.state).toBe("error");
    expect(job.error).toBe("gitnexus analyze exited 2: boom");
  });
});
