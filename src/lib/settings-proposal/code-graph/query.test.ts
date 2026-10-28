import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { assertNoSymlinkParts, readRepoFile } from "@/lib/api/repo-fs";
import type { TargetConfig } from "@/lib/config/target-config";
import { defaultRunner } from "@/lib/evidence/git";
import { gitnexusBin } from "@/lib/settings-proposal/code-graph/bin";
import { cloneDir } from "@/lib/settings-proposal/code-graph/clone";
import {
  fakeGitnexus,
  writeFakeIndex,
  type FakeGitnexusOptions,
} from "@/lib/settings-proposal/code-graph/fake-gitnexus";
import {
  CODE_GRAPH_MAX_CHARS,
  codeGraphContext,
  cutText,
  MAX_CONCEPTS,
  QUERY_TIMEOUT_MS,
  queryArgv,
  renderCodeGraph,
} from "@/lib/settings-proposal/code-graph/query";

const RESULT = {
  processes: [
    { id: "p1", summary: "Request handling", priority: 0.9, symbol_count: 2, step_count: 3 },
    { id: "p2", label: "Legacy flow" },
    { id: "p3" },
  ],
  process_symbols: [
    {
      id: "Function:src/server.ts:handleRequest",
      name: "handleRequest",
      filePath: "src/server.ts",
      startLine: 2,
    },
    {
      id: "Function:src/parse.ts:parseBody",
      name: "parseBody",
      filePath: "src/parse.ts",
      startLine: 1,
    },
  ],
  definitions: [
    {
      id: "Function:src/parse.ts:parseBody",
      name: "parseBody",
      filePath: "src/parse.ts",
      startLine: 1,
    },
    { id: "File:src/parse.ts", name: "parse.ts", filePath: "src/parse.ts" },
    {
      id: "Function:src/evil.ts:x",
      name: "x\ninjected line",
      filePath: "src/evil.ts ",
      startLine: 9,
    },
  ],
  timing: { wall: 80 },
};

let repo: string;
let studio: string;
let cfg: TargetConfig;

function ioWith(opts: FakeGitnexusOptions = {}) {
  const fake = fakeGitnexus(opts);
  return { io: { run: fake.run, readRepoFile, assertNoSymlinkParts }, spawns: fake.spawns };
}

function json(value: unknown) {
  return () => ({
    code: 0,
    stdout: `${JSON.stringify(value, null, 2)}\n`,
    stderr: "  GitNexus Query\n",
  });
}

beforeEach(async () => {
  repo = await realpath(await mkdtemp(join(tmpdir(), "code-graph-query-")));
  studio = `${repo}_studio`;
  await mkdir(studio);
  cfg = {
    id: "demo",
    repoPath: repo,
    studioPath: studio,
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
  await defaultRunner("git", ["-C", repo, "init", "-q"]);
  await writeFile(join(repo, "a.ts"), "export const a = 1;\n", "utf8");
  await defaultRunner("git", ["-C", repo, "add", "a.ts"]);
  const identity = ["-c", "user.name=t", "-c", "user.email=t@x", "-c", "commit.gpgsign=false"];
  await defaultRunner("git", ["-C", repo, ...identity, "commit", "-qm", "a"]);
});

afterEach(async () => {
  await rm(repo, { recursive: true, force: true });
  await rm(studio, { recursive: true, force: true });
});

describe("argv and binary", () => {
  test("queryArgv is exactly query <concept> -r <clone> -l 5 -c <task>", () => {
    expect(
      queryArgv("health check endpoint", "/r/app_studio/.code-graph/src", "find flaws"),
    ).toEqual([
      "query",
      "health check endpoint",
      "-r",
      "/r/app_studio/.code-graph/src",
      "-l",
      "5",
      "-c",
      "find flaws",
    ]);
  });

  test("gitnexusBin resolves the installed CLI entry", () => {
    const bin = gitnexusBin();
    expect(bin).toMatch(/\/gitnexus\/dist\/cli\/index\.js$/);
    expect(existsSync(bin)).toBe(true);
  });
});

describe("renderCodeGraph", () => {
  test("one line per flow, one per symbol with a line, no duplicates or file entries", () => {
    expect(renderCodeGraph(RESULT, 10_000)).toBe(
      [
        "flow: Request handling (3 steps)",
        "flow: Legacy flow",
        "handleRequest  src/server.ts:2",
        "parseBody  src/parse.ts:1",
        "x injected line  src/evil.ts:9",
      ].join("\n"),
    );
  });

  test("is empty for output that is not a result", () => {
    expect(renderCodeGraph("nope", 100)).toBe("");
    expect(renderCodeGraph({ processes: "x" }, 100)).toBe("");
    expect(renderCodeGraph({}, 100)).toBe("");
  });

  test("cuts to the limit with a trailing [cut] inside it", () => {
    const rendered = renderCodeGraph(RESULT, 60);
    expect(rendered.length).toBeLessThanOrEqual(60);
    expect(rendered.endsWith("\n[cut]")).toBe(true);
    expect(cutText("short", 10)).toBe("short");
    expect(cutText("0123456789", 10)).toBe("0123456789");
    expect(cutText("0123456789a", 10)).toBe("0123\n[cut]");
  });
});

describe("codeGraphContext", () => {
  test("is unavailable without concepts or without an index, spawning nothing", async () => {
    const { io, spawns } = ioWith({ query: json(RESULT) });
    expect(await codeGraphContext(io, cfg, [])).toEqual({
      available: false,
      reason: "this component has no code graph concepts",
      text: "",
    });
    expect(await codeGraphContext(io, cfg, ["health check endpoint"])).toEqual({
      available: false,
      reason: "no code graph index; press Index code graph on the dashboard",
      text: "",
    });
    expect(spawns).toEqual([]);
  });

  test("runs at most two concepts with the pinned CLI, clone path, task and timeout", async () => {
    await writeFakeIndex(cfg);
    const { io, spawns } = ioWith({ query: json(RESULT) });
    const graph = await codeGraphContext(io, cfg, ["one", "two", "three"]);
    expect(graph.available).toBe(true);
    expect(graph.reason).toBeNull();
    expect(graph.text.startsWith("one:\nflow: Request handling (3 steps)\n")).toBe(true);
    expect(graph.text).toContain("\ntwo:\nflow: Request handling");
    expect(graph.text.length).toBeLessThanOrEqual(CODE_GRAPH_MAX_CHARS);
    const clone = cloneDir(cfg);
    expect(clone).toBe(join(studio, ".code-graph", "src"));
    expect(spawns.map((s) => s.args.slice(1))).toEqual([
      queryArgv("one", clone, cfg.task),
      queryArgv("two", clone, cfg.task),
    ]);
    expect(spawns[0]?.cmd).toBe(process.execPath);
    expect(spawns[0]?.args[0]).toMatch(/\/dist\/cli\/index\.js$/);
    expect(spawns[0]?.opts).toEqual({ cwd: clone, timeoutMs: QUERY_TIMEOUT_MS });
    expect(MAX_CONCEPTS).toBe(2);
    expect(QUERY_TIMEOUT_MS).toBe(15_000);
  });

  test("caps the whole block and ends it with [cut]", async () => {
    await writeFakeIndex(cfg);
    const definitions = Array.from({ length: 200 }, (_, i) => ({
      id: `Function:src/f${i}.ts:fn${i}`,
      name: `function${i}`,
      filePath: `src/deeply/nested/module${i}.ts`,
      startLine: i + 1,
    }));
    const { io } = ioWith({ query: json({ processes: [], process_symbols: [], definitions }) });
    const graph = await codeGraphContext(io, cfg, ["a", "b"]);
    expect(graph.available).toBe(true);
    expect(graph.text.length).toBeLessThanOrEqual(CODE_GRAPH_MAX_CHARS);
    expect(graph.text.endsWith("\n[cut]")).toBe(true);
    expect(CODE_GRAPH_MAX_CHARS).toBe(800);
  });

  test("notes a stale index in the reason while still answering", async () => {
    await writeFakeIndex(cfg, undefined, "0123456789".repeat(4));
    const { io } = ioWith({ query: json(RESULT) });
    const graph = await codeGraphContext(io, cfg, ["a"]);
    expect(graph.available).toBe(true);
    expect(graph.reason).toMatch(/^index is stale: indexed 0123456, repo at [0-9a-f]{7}$/);
  });

  test("is unavailable when the CLI is missing, prints no JSON, or finds nothing", async () => {
    await writeFakeIndex(cfg);
    const missing = ioWith().io;
    expect(await codeGraphContext(missing, cfg, ["a"])).toEqual({
      available: false,
      reason: 'gitnexus query "a" exited 127: gitnexus query: not available in this test',
      text: "",
    });
    const text = ioWith({
      query: () => ({ code: 0, stdout: "  no index for repo\n", stderr: "" }),
    });
    expect(await codeGraphContext(text.io, cfg, ["a"])).toMatchObject({
      available: false,
      reason: 'gitnexus query "a" printed no JSON',
    });
    const empty = ioWith({ query: json({ processes: [], process_symbols: [], definitions: [] }) });
    expect(await codeGraphContext(empty.io, cfg, ["a"])).toEqual({
      available: false,
      reason: "the index has no flows or symbols matching the concepts",
      text: "",
    });
  });

  test("names the Error line of a failed query, not the banner", async () => {
    const stderr =
      "  GitNexus Query (1.6.12)\nfile:///x/local-backend.js:1435\n" +
      'Error: Repository "/r" not found. Available: a, b\n    at LocalBackend.select';
    await writeFakeIndex(cfg);
    const { io } = ioWith({ query: () => ({ code: 1, stdout: "", stderr }) });
    const graph = await codeGraphContext(io, cfg, ["a"]);
    expect(graph.available).toBe(false);
    expect(graph.reason).toBe(
      'gitnexus query "a" exited 1: Error: Repository "/r" not found. Available: a, b',
    );
  });
});
