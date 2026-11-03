import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { unavailableHost } from "@/lib/agent/fake-runner";
import { readRepoFile } from "@/lib/api/repo-fs";
import { deterministicTools } from "@/lib/components/deterministic-tools";
import { captureSourceState, sourceChanges } from "@/lib/components/deterministic-tools/source";
import {
  cfgWith,
  genCtx,
  hit,
  PATHS,
  semgrepOut,
  SETTINGS,
} from "@/lib/components/deterministic-tools/test-world";
import type { EvalCtx } from "@/lib/components/types";
import { defaultRunner, type Runner } from "@/lib/evidence/git";

const GAP = "src/Testing/tests/TestUtil.cs";
const FILES: Record<string, string> = {
  "src/Jobs/Runner.cs": 'class Runner { void A() { Process.Start("ls"); } }\n',
  "src/Api/Clean.cs": "class Clean { }\n",
  [GAP]: 'class TestUtil { void R() { Process.Start("sh"); } }\n',
  "src/Gone.cs": "class Gone { }\n",
  "README.md": "# demo\n",
};

let repo = "";
let skipped = [GAP];

async function git(...args: string[]): Promise<void> {
  const res = await defaultRunner("git", ["-C", repo, "-c", "core.fsmonitor=false", ...args]);
  if (res.code !== 0) throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`);
}

async function put(files: Record<string, string>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(repo, path)), { recursive: true });
    await writeFile(join(repo, path), content, "utf8");
  }
}

/**
 * Fakes only semgrep: the regression cases pass and the scan reports every candidate file
 * present on disk, except the `skipped` ones, which stay unscanned even when named in the
 * second pass (as a file over Semgrep's size limit would).
 */
const fakeSemgrep: Runner = async (cmd, args, opts) => {
  if (cmd === "git") return defaultRunner(cmd, args, opts);
  if (cmd === "semgrep") return { code: 0, stdout: "1.140.0\n", stderr: "" };
  const read = async (p: string) => (await readRepoFile(repo, p)) ?? "";
  if (skipped.some((p) => args.includes(p))) return semgrepOut([], []);
  if (args.includes(PATHS.shouldMatch)) {
    const content = await read(PATHS.shouldMatch);
    const result = hit(PATHS.shouldMatch, content, 'Process.Start("ls")');
    return semgrepOut([result], [PATHS.shouldMatch, PATHS.shouldNotMatch]);
  }
  const runner = hit("src/Jobs/Runner.cs", await read("src/Jobs/Runner.cs"), "Process.Start");
  const candidates = [...Object.keys(FILES), "src/Untracked.cs"].filter((p) => p.endsWith(".cs"));
  const scanned: string[] = [];
  for (const path of candidates) {
    if (!skipped.includes(path) && (await readRepoFile(repo, path)) !== null) scanned.push(path);
  }
  return semgrepOut([runner], scanned);
};

function realCtx(settings = SETTINGS): EvalCtx {
  return {
    cfg: { ...cfgWith(settings), repoPath: repo },
    agent: unavailableHost(),
    adapter: {
      start: async () => ({ runId: "r", label: "l" }),
      stop: async () => undefined,
      status: async () => ({ running: false, detail: "" }),
      readiness: async () => [],
    },
    run: fakeSemgrep,
    readFile: (p) => readRepoFile(repo, p),
    readTarget: (p) => readRepoFile(repo, p),
    writeWorkFile: async (rel, content) => {
      const path = join(repo, ".work", rel);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, content, "utf8");
      return path;
    },
    now: () => new Date("2026-10-27T12:00:00.000Z"),
  };
}

beforeEach(async () => {
  skipped = [GAP];
  repo = await mkdtemp(join(tmpdir(), "dt-repo-"));
  await git("init", "-q");
  await put(FILES);
  await git("add", ".");
  await git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "init");
  await unlink(join(repo, "src/Gone.cs"));
  await put({ "src/Untracked.cs": "class Untracked { }\n" });
});

afterEach(async () => {
  await rm(repo, { recursive: true, force: true });
});

describe("captureSourceState against a real git repo", () => {
  test("expects tracked, present files with the extension under the roots", async () => {
    const ctx = realCtx();
    const result = await captureSourceState(ctx, SETTINGS, new Set(["src/Api/Clean.cs"]));
    if (!result.ok) throw new Error(result.problem);
    expect([...result.state.files.keys()].sort()).toEqual([
      "src/Jobs/Runner.cs",
      "src/Testing/tests/TestUtil.cs",
    ]);
    expect(result.state.deleted).toEqual(["src/Gone.cs"]);
    expect(result.state.head).toMatch(/^[0-9a-f]{40}$/);
  });

  test("detects a second edit to an already-modified file by its content hash", async () => {
    await put({ "src/Api/Clean.cs": "class Clean { int a; }\n" });
    const ctx = realCtx();
    const before = await captureSourceState(ctx, SETTINGS, new Set());
    await put({ "src/Api/Clean.cs": "class Clean { int b; }\n" });
    const after = await captureSourceState(ctx, SETTINGS, new Set());
    if (!before.ok || !after.ok) throw new Error("state capture failed");
    expect(before.state.untrackedHash).toBe(after.state.untrackedHash);
    expect(sourceChanges(before.state, after.state)).toEqual([
      "1 expected files changed or appeared: src/Api/Clean.cs",
    ]);
  });

  test("detects an untracked file that appears under the scan roots", async () => {
    const ctx = realCtx();
    const before = await captureSourceState(ctx, SETTINGS, new Set());
    await put({ "src/Later.txt": "notes\n", ".work/scans/x.json": "{}\n" });
    const after = await captureSourceState(ctx, SETTINGS, new Set());
    if (!before.ok || !after.ok) throw new Error("state capture failed");
    expect(sourceChanges(before.state, after.state)).toEqual([
      "untracked files under the scan roots changed",
    ]);
  });

  test("never runs a clean filter the repo's git config defines", async () => {
    const marker = join(repo, ".git", "filter-ran");
    await git("config", "filter.probe.clean", `sh -c 'echo ran >> "${marker}"; cat'`);
    await put({ ".gitattributes": "*.cs filter=probe\n" });
    await put({ "src/Api/Clean.cs": "class Cl3an { }\n" });
    const result = await captureSourceState(realCtx(), SETTINGS, new Set());
    expect(result.ok).toBe(true);
    await expect(readFile(marker, "utf8")).rejects.toThrow(/ENOENT/);
  });
});

async function applyPlan(ctx: EvalCtx): Promise<void> {
  const plan = await deterministicTools.plan(genCtx({}, ctx.cfg));
  await put(Object.fromEntries(plan.changes.map((c) => [c.path, c.after])));
}

describe("deterministicTools.evaluate against a real git repo", () => {
  test("a tracked file the scan skipped blocks the result: the testutil gap", async () => {
    await applyPlan(realCtx());
    const r = await deterministicTools.evaluate(realCtx());
    expect(r.state).toBe("blocked");
    expect(r.gap).toBe(`1 expected files were not scanned: ${GAP}`);
    expect(r.interpreted).toContain(
      "1 tracked files are missing from the working tree: src/Gone.cs",
    );
    const saved = JSON.parse(await readFile(join(repo, ".work", PATHS.recordWork), "utf8"));
    expect(saved).toMatchObject({
      analysis_status: "blocked",
      coverage_complete: false,
      needs_review: true,
      not_scanned: ["src/Gone.cs", GAP],
      matches: [{ path: "src/Jobs/Runner.cs", api: SETTINGS.rule.id, expression: "Process.Start" }],
      positions: [{ path: "src/Jobs/Runner.cs", line: 1 }],
    });
  });

  test("a tracked file outside a sparse checkout blocks the result", async () => {
    skipped = [];
    await git("checkout", "--", "src/Gone.cs");
    await git("sparse-checkout", "set", "--no-cone", "/*", "!/src/Api/");
    await applyPlan(realCtx());
    const r = await deterministicTools.evaluate(realCtx());
    expect(r.state).toBe("blocked");
    expect(r.gap).toBe("1 tracked files are missing from the working tree: src/Api/Clean.cs");
    const saved = JSON.parse(await readFile(join(repo, ".work", PATHS.recordWork), "utf8"));
    expect(saved).toMatchObject({ coverage_complete: false, not_scanned: ["src/Api/Clean.cs"] });
  });

  test("evidence the check writes under .work/ is not a source change", async () => {
    skipped = [];
    await git("checkout", "--", "src/Gone.cs");
    const ctx = realCtx({ ...SETTINGS, paths: ["."] });
    await applyPlan(ctx);
    const r = await deterministicTools.evaluate(ctx);
    expect(r.gap).toBeNull();
    expect(r.state).toBe("established");
  });
});
