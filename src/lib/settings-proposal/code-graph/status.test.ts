import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { assertNoSymlinkParts, readRepoFile } from "@/lib/api/repo-fs";
import type { TargetConfig } from "@/lib/config/target-config";
import { defaultRunner } from "@/lib/evidence/git";
import { cloneDir } from "@/lib/settings-proposal/code-graph/clone";
import { fakeGitnexus, writeFakeIndex } from "@/lib/settings-proposal/code-graph/fake-gitnexus";
import {
  codeGraphView,
  graphStatus,
  META_FILES,
  readGraphMeta,
  shortSha,
} from "@/lib/settings-proposal/code-graph/status";

const HEAD = "a".repeat(40);
const OTHER = "b".repeat(40);
const RECORD = ".code-graph/src/.gitnexus/gitnexus.json";
const MIRROR = ".code-graph/src/.gitnexus/meta.json";

let repo: string;
let studio: string;
let cfg: TargetConfig;
const io = { readRepoFile, assertNoSymlinkParts };

async function git(...args: string[]): Promise<string> {
  const result = await defaultRunner("git", ["-C", repo, ...args]);
  if (result.code !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

beforeEach(async () => {
  repo = await realpath(await mkdtemp(join(tmpdir(), "code-graph-status-")));
  studio = `${repo}_studio`;
  await mkdir(studio);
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
});

afterEach(async () => {
  await rm(repo, { recursive: true, force: true });
  await rm(studio, { recursive: true, force: true });
});

describe("graphStatus", () => {
  test("missing without a record, current when it names HEAD, stale otherwise", () => {
    const meta = { repoPath: "/r", lastCommit: HEAD, indexedAt: "2026-10-28T00:00:00.000Z" };
    expect(graphStatus(null, HEAD)).toBe("missing");
    expect(graphStatus(meta, HEAD)).toBe("current");
    expect(graphStatus(meta, OTHER)).toBe("stale");
    expect(graphStatus(meta, "unknown")).toBe("stale");
  });

  test("shortSha keeps unknown as it is", () => {
    expect(shortSha(HEAD)).toBe("aaaaaaa");
    expect(shortSha("unknown")).toBe("unknown");
  });
});

describe("readGraphMeta", () => {
  test("reads the record from the clone under the studio folder, never the repo", async () => {
    expect(META_FILES).toEqual([RECORD, MIRROR]);
    expect(await readGraphMeta(io, cfg)).toEqual({ meta: null, file: null, reason: null });
    await mkdir(join(repo, ".gitnexus"));
    const inRepo = { repoPath: repo, lastCommit: HEAD, indexedAt: "2026-10-29T00:00:00.000Z" };
    await writeFile(join(repo, ".gitnexus", "gitnexus.json"), JSON.stringify(inRepo), "utf8");
    expect(await readGraphMeta(io, cfg)).toEqual({ meta: null, file: null, reason: null });
  });

  test("parses meta.json and prefers gitnexus.json when both exist", async () => {
    await writeFakeIndex(cfg, { nodes: 10, processes: 2 }, HEAD);
    const fromMirror = await readGraphMeta(io, cfg);
    expect(fromMirror.file).toBe(MIRROR);
    expect(fromMirror.meta).toMatchObject({ lastCommit: HEAD, stats: { nodes: 10, processes: 2 } });
    const newer = { repoPath: repo, lastCommit: OTHER, indexedAt: "2026-10-29T00:00:00.000Z" };
    await writeFile(
      join(cloneDir(cfg), ".gitnexus", "gitnexus.json"),
      JSON.stringify(newer),
      "utf8",
    );
    const preferred = await readGraphMeta(io, cfg);
    expect(preferred.file).toBe(RECORD);
    expect(preferred.meta?.lastCommit).toBe(OTHER);
  });

  test("names a record that is not JSON or not shaped like one", async () => {
    const graph = join(cloneDir(cfg), ".gitnexus");
    await mkdir(graph, { recursive: true });
    await writeFile(join(graph, "meta.json"), "{nope", "utf8");
    expect(await readGraphMeta(io, cfg)).toEqual({
      meta: null,
      file: MIRROR,
      reason: `${MIRROR} is not valid JSON`,
    });
    await writeFile(join(graph, "meta.json"), '{"lastCommit": 5}', "utf8");
    const shape = await readGraphMeta(io, cfg);
    expect(shape.meta).toBeNull();
    expect(shape.reason).toMatch(
      /^\.code-graph\/src\/\.gitnexus\/meta\.json is not a gitnexus index record: /,
    );
  });

  test("refuses a symlinked .code-graph directory", async () => {
    const outside = await mkdtemp(join(tmpdir(), "code-graph-outside-"));
    try {
      await symlink(outside, join(studio, ".code-graph"));
      await expect(readGraphMeta(io, cfg)).rejects.toThrow(".code-graph is a symlink");
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
});

describe("codeGraphView", () => {
  test("reports missing, current and stale against the repo's HEAD", async () => {
    const { run } = fakeGitnexus();
    const deps = { ...io, run };
    await git("init", "-q");
    await writeFile(join(repo, "a.ts"), "export const a = 1;\n", "utf8");
    await git("add", "a.ts");
    await git(
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@x",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-qm",
      "a",
    );
    const head = await git("rev-parse", "HEAD");
    expect(await codeGraphView(deps, cfg)).toEqual({
      status: "missing",
      indexedCommit: null,
      indexedAt: null,
      nodes: null,
      processes: null,
      headCommit: head,
      reason: null,
    });
    await writeFakeIndex(cfg, { nodes: 2607, processes: 140 });
    expect(await codeGraphView(deps, cfg)).toMatchObject({
      status: "current",
      indexedCommit: head,
      indexedAt: "2026-10-28T12:00:00.000Z",
      nodes: 2607,
      processes: 140,
    });
    await writeFakeIndex(cfg, { nodes: 2607, processes: 140 }, OTHER);
    expect(await codeGraphView(deps, cfg)).toMatchObject({ status: "stale", indexedCommit: OTHER });
  });

  test("is missing with the reason when the record cannot be read safely", async () => {
    const outside = await mkdtemp(join(tmpdir(), "code-graph-outside-"));
    try {
      await symlink(outside, join(studio, ".code-graph"));
      const view = await codeGraphView({ ...io, run: fakeGitnexus().run }, cfg);
      expect(view.status).toBe("missing");
      expect(view.headCommit).toBe("unknown");
      expect(view.reason).toContain(".code-graph is a symlink");
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
});
