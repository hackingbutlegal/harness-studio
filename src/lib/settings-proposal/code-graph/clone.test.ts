import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { assertNoSymlinkParts, readRepoFile } from "@/lib/api/repo-fs";
import type { TargetConfig } from "@/lib/config/target-config";
import { defaultRunner, type Runner } from "@/lib/evidence/git";
import {
  CLONE_GIT_TIMEOUT_MS,
  CLONE_REL,
  cloneDir,
  ensureClone,
  type CloneIo,
} from "@/lib/settings-proposal/code-graph/clone";

let repo: string;
let studio: string;
let cfg: TargetConfig;
let events: string[];

const emit = (message: string) => {
  events.push(message);
};

const IDENTITY = ["-c", "user.name=t", "-c", "user.email=t@x", "-c", "commit.gpgsign=false"];

async function git(dir: string, ...args: string[]): Promise<string> {
  const result = await defaultRunner("git", ["-C", dir, ...args]);
  if (result.code !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

async function commit(file: string, content: string): Promise<string> {
  await writeFile(join(repo, file), content, "utf8");
  await git(repo, "add", file);
  await git(repo, ...IDENTITY, "commit", "-qm", file);
  return git(repo, "rev-parse", "HEAD");
}

/** Records every git spawn and runs it for real. */
function recordingIo(): { io: CloneIo; gitCalls: string[][] } {
  const gitCalls: string[][] = [];
  const run: Runner = (cmd, args, opts) => {
    if (cmd === "git") gitCalls.push([...args, `timeout=${opts?.timeoutMs ?? "none"}`]);
    return defaultRunner(cmd, args, opts);
  };
  return { io: { run, readRepoFile, assertNoSymlinkParts }, gitCalls };
}

beforeEach(async () => {
  repo = await realpath(await mkdtemp(join(tmpdir(), "code-graph-clone-")));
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
  await git(repo, "init", "-q");
  await commit("a.ts", "export const a = 1;\n");
});

afterEach(async () => {
  await rm(repo, { recursive: true, force: true });
  await rm(studio, { recursive: true, force: true });
});

describe("ensureClone", () => {
  test("cloneDir is <studio>/.code-graph/src", () => {
    expect(cloneDir(cfg)).toBe(join(studio, ".code-graph", "src"));
    expect(CLONE_REL).toBe(".code-graph/src");
  });

  test("makes a shared clone checked out at HEAD without copying objects", async () => {
    const head = await git(repo, "rev-parse", "HEAD");
    const { io, gitCalls } = recordingIo();
    expect(await ensureClone(io, cfg, head, emit)).toEqual({ ok: true });
    const clone = cloneDir(cfg);
    const alternates = await readFile(join(clone, ".git", "objects", "info", "alternates"), "utf8");
    expect(alternates.trim()).toBe(join(repo, ".git", "objects"));
    expect(await git(clone, "rev-parse", "HEAD")).toBe(head);
    expect(await git(clone, "symbolic-ref", "-q", "HEAD").catch(() => "detached")).toBe("detached");
    expect(await readFile(join(clone, "a.ts"), "utf8")).toBe("export const a = 1;\n");
    expect(events).toEqual([`cloning the repo into ${clone} (shared objects, no copy)`]);
    expect(gitCalls).toEqual([
      [
        "-c",
        "core.fsmonitor=false",
        "clone",
        "-q",
        "--shared",
        "--no-checkout",
        repo,
        clone,
        `timeout=${CLONE_GIT_TIMEOUT_MS}`,
      ],
      [
        "-c",
        "core.fsmonitor=false",
        "-C",
        clone,
        "checkout",
        "-q",
        "--detach",
        head,
        `timeout=${CLONE_GIT_TIMEOUT_MS}`,
      ],
    ]);
    expect(CLONE_GIT_TIMEOUT_MS).toBe(120_000);
  });

  test("updates an existing clone to a new HEAD and keeps untracked files in it", async () => {
    const first = await git(repo, "rev-parse", "HEAD");
    const { io } = recordingIo();
    await ensureClone(io, cfg, first, emit);
    const clone = cloneDir(cfg);
    await mkdir(join(clone, ".gitnexus"));
    await writeFile(join(clone, ".gitnexus", "meta.json"), "{}", "utf8");
    const second = await commit("b.ts", "export const b = 2;\n");
    events = [];
    const { io: again, gitCalls } = recordingIo();
    expect(await ensureClone(again, cfg, second, emit)).toEqual({ ok: true });
    expect(await git(clone, "rev-parse", "HEAD")).toBe(second);
    expect(await readFile(join(clone, "b.ts"), "utf8")).toBe("export const b = 2;\n");
    expect(await readFile(join(clone, ".gitnexus", "meta.json"), "utf8")).toBe("{}");
    expect(events).toEqual([`updating the clone to ${second.slice(0, 7)}`]);
    expect(gitCalls.map((call) => call.slice(4, 6))).toEqual([
      ["fetch", "-q"],
      ["checkout", "-q"],
    ]);
  });

  test("follows a HEAD that is not on any branch", async () => {
    const first = await git(repo, "rev-parse", "HEAD");
    const second = await commit("b.ts", "export const b = 2;\n");
    await git(repo, "checkout", "-q", "--detach", first);
    const { io } = recordingIo();
    expect(await ensureClone(io, cfg, first, emit)).toEqual({ ok: true });
    expect(await git(cloneDir(cfg), "rev-parse", "HEAD")).toBe(first);
    await git(repo, "checkout", "-q", "--detach", second);
    expect(await ensureClone(io, cfg, second, emit)).toEqual({ ok: true });
    expect(await git(cloneDir(cfg), "rev-parse", "HEAD")).toBe(second);
  });
});

describe("ensureClone refusals and failures", () => {
  test("refuses a symlinked .code-graph before spawning anything", async () => {
    const outside = await mkdtemp(join(tmpdir(), "code-graph-outside-"));
    try {
      await symlink(outside, join(studio, ".code-graph"));
      const { io, gitCalls } = recordingIo();
      const result = await ensureClone(io, cfg, "a".repeat(40), emit);
      expect(result).toEqual({
        ok: false,
        reason: expect.stringContaining(".code-graph is a symlink"),
      });
      expect(gitCalls).toEqual([]);
      expect(events).toEqual([]);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  test("refuses a symlinked src under .code-graph and a missing studio folder", async () => {
    const outside = await mkdtemp(join(tmpdir(), "code-graph-outside-"));
    try {
      await mkdir(join(studio, ".code-graph"));
      await symlink(outside, join(studio, ".code-graph", "src"));
      const { io, gitCalls } = recordingIo();
      const linked = await ensureClone(io, cfg, "a".repeat(40), emit);
      expect(linked).toMatchObject({
        ok: false,
        reason: expect.stringContaining("src is a symlink"),
      });
      await rm(studio, { recursive: true, force: true });
      const missing = await ensureClone(io, cfg, "a".repeat(40), emit);
      expect(missing).toMatchObject({ ok: false, reason: expect.stringContaining("ENOENT") });
      expect(gitCalls).toEqual([]);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  test("refuses a repo without a HEAD commit before spawning anything", async () => {
    const { io, gitCalls } = recordingIo();
    expect(await ensureClone(io, cfg, "unknown", emit)).toEqual({
      ok: false,
      reason:
        `${repo} has no HEAD commit (not a git repository, or no commits yet); ` +
        "the code graph follows commits",
    });
    expect(gitCalls).toEqual([]);
  });

  test("names the failed git command and its first error line", async () => {
    const { io } = recordingIo();
    const missing = "f".repeat(40);
    const result = await ensureClone(io, cfg, missing, emit);
    expect(result).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/^git checkout exited \d+: fatal: /),
    });
    const stub: CloneIo = {
      ...io,
      run: async () => ({ code: 124, stdout: "", stderr: "[runner] timed out after 120000ms\n" }),
    };
    expect(await ensureClone(stub, cfg, missing, emit)).toEqual({
      ok: false,
      reason: "git fetch timed out after 120000ms",
    });
  });
});
