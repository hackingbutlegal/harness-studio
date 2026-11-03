import { describe, expect, test } from "vitest";

import { deterministicTools } from "@/lib/components/deterministic-tools";
import type { RunResult } from "@/lib/evidence/git";
import {
  cfgWith,
  evalCtx,
  fullScan,
  hit,
  makeWorld,
  passingRegression,
  PATHS,
  REPO,
  scanCalls,
  scanRecord,
  semgrepOut,
  SETTINGS,
  SHA,
  STUDIO,
  type Hit,
  type World,
} from "@/lib/components/deterministic-tools/test-world";

const RUNNER = "src/Jobs/Runner.cs";
const USERS = "src/Data/Users.cs";

/** `semgrep --version` and the regression scan run in the studio folder; the rest in the repo. */
function expectedCwd(call: World["calls"][number]): string {
  const inStudio = call.cmd === "semgrep" || call.args.includes(PATHS.shouldMatch);
  return inStudio ? STUDIO : REPO;
}

describe("deterministicTools.evaluate runs from the studio folder", () => {
  test("reads the rule from the studio folder, names it in the limit and leaves the repo alone", async () => {
    const world = await makeWorld();
    const sources = JSON.stringify(world.files);
    const r = await deterministicTools.evaluate(evalCtx(world));
    expect(r.state).toBe("established");
    expect(r.limit).toMatch(
      /\. Proved from \/repo_studio with the repo added; start Claude Code there to get the same behaviour\.$/,
    );
    const copy = await deterministicTools.evaluate(
      evalCtx(world, { ...cfgWith(SETTINGS), usage: "copy-into-repo" }),
    );
    expect(copy.limit).toMatch(
      /\. Proved the copy in \/repo_studio; a copy you placed in the repo is not verified by this check\.$/,
    );
    expect(JSON.stringify(world.files)).toBe(sources);
  });
});

describe("deterministicTools.evaluate on a complete scan", () => {
  test("full coverage is established and the matches are recorded for review", async () => {
    const world = await makeWorld();
    const r = await deterministicTools.evaluate(evalCtx(world));
    expect(r.state).toBe("established");
    expect(r.gap).toBeNull();
    expect(r.interpreted).toContain("3 matches need review; a match is not a finding");
    expect(r.interpreted.join(" ")).not.toMatch(/\d+ findings?/);
    expect(r.observed).toContain(
      "regression: should-match case matched 1 times; should-not-match case matched 0 times",
    );
    expect(r.observed).toContain(
      `match: ${USERS}:3 ${SETTINGS.rule.id}: ctx.Users.FromSqlRaw(sql)`,
    );
    expect(r.limit).toMatch(/a match is not a finding/);
    expect(r.evidencePaths).toEqual([
      `/repo_studio/.work/${PATHS.regressionRawWork}`,
      `/repo_studio/.work/${PATHS.rawWork}`,
      `/repo_studio/.work/${PATHS.recordWork}`,
    ]);
  });

  test("the saved comparison keys matches on path, API and expression, duplicates kept", async () => {
    const world = await makeWorld();
    await deterministicTools.evaluate(evalCtx(world));
    const api = SETTINGS.rule.id;
    expect(scanRecord(world)).toEqual({
      analysis_status: "complete",
      coverage_complete: true,
      needs_review: true,
      reason: "3 matches need review; a match is not a finding",
      matches: [
        { path: USERS, api, expression: "ctx.Users.FromSqlRaw(sql)" },
        { path: RUNNER, api, expression: 'Process.Start("ls")' },
        { path: RUNNER, api, expression: 'Process.Start("ls")' },
      ],
      positions: [
        { path: USERS, line: 3 },
        { path: RUNNER, line: 3 },
        { path: RUNNER, line: 4 },
      ],
      not_scanned: [],
    });
    expect(world.written[PATHS.rawWork]).toBe(fullScan(world).stdout);
  });

  test("no matches with full coverage is established and needs no review", async () => {
    const world = await makeWorld({
      scan: (w) =>
        semgrepOut(
          [],
          w.tracked.filter((p) => p.endsWith(".cs")),
        ),
    });
    const r = await deterministicTools.evaluate(evalCtx(world));
    expect(r.state).toBe("established");
    expect(scanRecord(world)).toMatchObject({ needs_review: false, matches: [], positions: [] });
    expect(r.interpreted.join(" ")).toMatch(/not proof the API is absent/);
  });

  test("scans run as argv through env with fsmonitor off, never through the repo script", async () => {
    const world = await makeWorld();
    await deterministicTools.evaluate(evalCtx(world));
    const guard = ["GIT_CONFIG_COUNT=1", "GIT_CONFIG_KEY_0=core.fsmonitor"];
    const [regression, scan] = scanCalls(world);
    expect(regression?.slice(0, 2)).toEqual(guard);
    expect(regression?.slice(-2)).toEqual([PATHS.shouldMatch, PATHS.shouldNotMatch]);
    expect(scan?.slice(3, 7)).toEqual(["semgrep", "scan", "--config", `${STUDIO}/${PATHS.rule}`]);
    expect(regression?.slice(3, 7)).toEqual(scan?.slice(3, 7));
    expect(scan?.at(-1)).toBe("src");
    expect(world.calls.some((call) => call.cmd === "bash")).toBe(false);
    const own = world.calls.filter((call) => !call.args.includes("rev-parse"));
    expect(own.map((call) => call.cwd)).toEqual(own.map(expectedCwd));
    expect(own.every((call) => (call.timeoutMs ?? 0) > 0)).toBe(true);
    const gitCalls = world.calls.filter((call) => call.cmd === "git");
    expect(gitCalls.every((call) => call.args.includes("core.fsmonitor=false"))).toBe(true);
    const subcommands = gitCalls.map((call) => call.args.find((a) => /^[a-z][a-z-]*$/.test(a)));
    expect(new Set(subcommands)).toEqual(new Set(["ls-files", "rev-parse"]));
  });

  test("with the whole repo as root, the rule's own cases are neither expected nor matches", async () => {
    const settings = { ...SETTINGS, paths: ["."] };
    const cfg = cfgWith(settings);
    const world = await makeWorld({}, cfg);
    world.tracked.push(PATHS.shouldMatch, PATHS.shouldNotMatch);
    world.scan = (w) => {
      const own = hit(PATHS.shouldMatch, w.studio[PATHS.shouldMatch] ?? "", 'Process.Start("ls")');
      const out = JSON.parse(fullScan(w).stdout) as { results: unknown[] };
      const scanned = Object.keys(w.files).filter((p) => p.endsWith(".cs") && !p.startsWith("."));
      return semgrepOut([...(out.results as never[]), own], scanned);
    };
    const r = await deterministicTools.evaluate(evalCtx(world, cfg));
    expect(r.state).toBe("established");
    expect((scanRecord(world)["matches"] as unknown[]).length).toBe(3);
  });
});

function withoutFile(world: World, path: string): string[] {
  return world.tracked.filter((p) => p.endsWith(".cs") && p !== path);
}

const gapFile = "src/Testing/tests/TestUtil.cs";
const gapSource = 'class TestUtil { void R() { Process.Start("sh"); } }\n';

/** A first scan that skips `gapFile` as Semgrep's tests/ ignore entry would. */
function firstPassSkipping(w: World): RunResult {
  const out = JSON.parse(fullScan(w).stdout) as { results: Hit[] };
  return semgrepOut(out.results, withoutFile(w, gapFile));
}

describe("deterministicTools.evaluate second pass over skipped files", () => {
  test("a file the first scan skipped is scanned by name in a second pass", async () => {
    const world = await makeWorld();
    world.tracked.push(gapFile);
    world.files[gapFile] = gapSource;
    world.scan = (w, args) =>
      args.includes(gapFile)
        ? semgrepOut([hit(gapFile, gapSource, 'Process.Start("sh")')], [gapFile])
        : firstPassSkipping(w);
    const r = await deterministicTools.evaluate(evalCtx(world));
    expect(r.state).toBe("established");
    expect(r.observed).toContain(
      "second pass: 1 expected files the first scan skipped (ignore rules) were scanned by " +
        "name; semgrep exited 0; 1 matches, 0 errors, 1 files scanned",
    );
    const named = world.calls.filter((c) => c.cmd === "env" && c.args.includes(gapFile));
    expect(named).toHaveLength(1);
    expect(named[0]?.args.slice(-1)).toEqual([gapFile]);
    expect(named[0]?.cwd).toBe("/repo");
    expect(world.written[PATHS.namedRawWork]).toBeDefined();
    expect(r.evidencePaths).toContain(`/repo_studio/.work/${PATHS.namedRawWork}`);
    expect(scanRecord(world)).toMatchObject({
      analysis_status: "complete",
      coverage_complete: true,
    });
    expect((scanRecord(world)["matches"] as unknown[]).length).toBe(4);
  });

  test("no second pass runs when the first scan covered every expected file", async () => {
    const world = await makeWorld();
    await deterministicTools.evaluate(evalCtx(world));
    expect(world.calls.filter((c) => c.cmd === "env").map((c) => c.args.at(-1))).toEqual([
      PATHS.shouldNotMatch,
      "src",
    ]);
    expect(world.written[PATHS.namedRawWork]).toBeUndefined();
  });
});

describe("deterministicTools.evaluate on an incomplete scan", () => {
  test("an expected file Semgrep skips even when named blocks the result and is listed", async () => {
    const world = await makeWorld();
    world.tracked.push(gapFile);
    world.files[gapFile] = gapSource;
    world.scan = (w, args) => (args.includes(gapFile) ? semgrepOut([], []) : firstPassSkipping(w));
    const r = await deterministicTools.evaluate(evalCtx(world));
    expect(r.state).toBe("blocked");
    expect(r.gap).toBe(`1 expected files were not scanned: ${gapFile}`);
    expect(r.interpreted.join(" ")).toMatch(/named files bypass ignore rules/);
    expect(scanRecord(world)).toMatchObject({
      analysis_status: "blocked",
      coverage_complete: false,
      needs_review: true,
      not_scanned: [gapFile],
    });
    expect((scanRecord(world)["matches"] as unknown[]).length).toBe(3);
  });

  test("a tracked file missing from the working tree blocks the result and is listed", async () => {
    const world = await makeWorld();
    world.tracked.push("src/Gone.cs");
    const r = await deterministicTools.evaluate(evalCtx(world));
    expect(r.state).toBe("blocked");
    expect(r.gap).toBe("1 tracked files are missing from the working tree: src/Gone.cs");
    expect(r.interpreted.join(" ")).toMatch(/widen the sparse checkout/);
    expect(r.observed).toContain(
      "expected: 3 tracked files ending in .cs under src; 1 missing from the working tree; " +
        `HEAD ${SHA}`,
    );
    expect(scanRecord(world)).toMatchObject({
      analysis_status: "blocked",
      coverage_complete: false,
      needs_review: true,
      not_scanned: ["src/Gone.cs"],
    });
  });

  test("when every expected file is missing from the working tree, it blocks", async () => {
    const world = await makeWorld({
      tracked: ["README.md", "src/Gone.cs"],
      scan: () => semgrepOut([], []),
    });
    const r = await deterministicTools.evaluate(evalCtx(world));
    expect(r.state).toBe("blocked");
    expect(r.gap).toBe("1 tracked files are missing from the working tree: src/Gone.cs");
    expect(scanRecord(world)).toMatchObject({ coverage_complete: false, needs_review: null });
  });

  test("semgrep errors block the result even with full coverage", async () => {
    const error = { code: 3, level: "warn", type: "Syntax error", path: USERS, message: "bad" };
    const world = await makeWorld();
    world.scan = (w) => {
      const out = JSON.parse(fullScan(w).stdout) as { paths: { scanned: string[] } };
      return semgrepOut([], out.paths.scanned, [error]);
    };
    const r = await deterministicTools.evaluate(evalCtx(world));
    expect(r.state).toBe("blocked");
    expect(r.gap).toBe(`semgrep reported 1 errors: warn Syntax error in ${USERS}: bad`);
    expect(scanRecord(world)).toMatchObject({ coverage_complete: true, needs_review: null });
  });

  test("a fatal exit with unreadable output blocks with semgrep's stderr", async () => {
    const world = await makeWorld({
      scan: () => ({ code: 2, stdout: "", stderr: "Invalid scanning root: src" }),
    });
    const r = await deterministicTools.evaluate(evalCtx(world));
    expect(r.state).toBe("blocked");
    expect(r.gap).toBe(
      "the scan's output could not be read: semgrep output is not a JSON object " +
        "(exit 2: Invalid scanning root: src)",
    );
    expect(scanRecord(world)).toMatchObject({ analysis_status: "blocked", needs_review: null });
  });

  test("a fatal exit code blocks even when the JSON parses", async () => {
    const world = await makeWorld();
    world.scan = (w) => ({ ...fullScan(w), code: 2 });
    const r = await deterministicTools.evaluate(evalCtx(world));
    expect(r.state).toBe("blocked");
    expect(r.gap).toBe("semgrep exited 2");
  });

  test("a match position that does not fit the file blocks instead of guessing", async () => {
    const world = await makeWorld();
    world.scan = (w) => {
      const bad = hit(RUNNER, w.files[RUNNER] ?? "", 'Process.Start("ls")');
      bad["start"] = { line: 1, col: 1, offset: 70 };
      return semgrepOut([bad], withoutFile(w, ""));
    };
    const r = await deterministicTools.evaluate(evalCtx(world));
    expect(r.state).toBe("blocked");
    expect(r.gap).toMatch(/^cannot read the matched expressions: semgrep reported .*Runner\.cs:1/);
    expect(scanRecord(world)).toMatchObject({ needs_review: true, matches: [] });
  });
});

describe("deterministicTools.evaluate when the source moves", () => {
  test("an edit to an expected file during the scan blocks the result", async () => {
    const world = await makeWorld();
    world.scan = (w) => {
      const out = fullScan(w);
      w.files["src/Api/Clean.cs"] = "class Clean { int x; }\n";
      return out;
    };
    const r = await deterministicTools.evaluate(evalCtx(world));
    expect(r.state).toBe("blocked");
    expect(r.gap).toBe(
      "source changed during scanning: 1 expected files changed or appeared: src/Api/Clean.cs",
    );
    expect(r.interpreted.join(" ")).toMatch(/re-run the check while nothing edits the tree/);
  });

  test("a commit or a new untracked file during the scan blocks the result", async () => {
    const world = await makeWorld();
    world.scan = (w) => {
      w.head = "f".repeat(40);
      w.untracked = ["src/New.cs"];
      return fullScan(w);
    };
    const r = await deterministicTools.evaluate(evalCtx(world));
    expect(r.state).toBe("blocked");
    expect(r.gap).toMatch(/^source changed during scanning: HEAD moved from 0123/);
    expect(r.gap).toContain("untracked files under the scan roots changed");
  });
});

describe("deterministicTools.evaluate when Semgrep's inputs change during a scan", () => {
  test("a rule edited during the main scan blocks without an inventory", async () => {
    const world = await makeWorld();
    world.scan = (w) => {
      const out = fullScan(w);
      w.studio[PATHS.rule] = `${w.studio[PATHS.rule] ?? ""}# edited\n`;
      return out;
    };
    const r = await deterministicTools.evaluate(evalCtx(world));
    expect(r.state).toBe("blocked");
    expect(r.gap).toBe(`rule or regression files changed during the scan: ${PATHS.rule}`);
    expect(r.observed).toContain(`changed during the scan: ${PATHS.rule}`);
    expect(scanRecord(world)).toMatchObject({
      analysis_status: "blocked",
      needs_review: null,
      matches: [],
    });
  });

  test("a case edited during the regression run blocks before the main scan", async () => {
    const world = await makeWorld();
    world.regression = (w) => {
      const out = passingRegression(w);
      w.studio[PATHS.shouldNotMatch] = 'class X { void R() { Process.Start("ls"); } }\n';
      return out;
    };
    const r = await deterministicTools.evaluate(evalCtx(world));
    expect(r.state).toBe("blocked");
    expect(r.gap).toBe(`rule or regression files changed during the scan: ${PATHS.shouldNotMatch}`);
    expect(scanCalls(world)).toHaveLength(1);
  });

  test("a rule that cannot be read back after the scan counts as changed", async () => {
    const world = await makeWorld();
    const ctx = evalCtx(world);
    let scanned = false;
    world.scan = (w) => {
      scanned = true;
      return fullScan(w);
    };
    const read = ctx.readFile;
    ctx.readFile = async (p) => {
      if (scanned && p === PATHS.rule) throw new Error("it resolves outside the repo");
      return read(p);
    };
    const r = await deterministicTools.evaluate(ctx);
    expect(r.state).toBe("blocked");
    expect(r.gap).toBe(
      "rule or regression files changed during the scan: " +
        `${PATHS.rule} (unreadable: it resolves outside the repo)`,
    );
  });
});

describe("deterministicTools.evaluate regression run problems", () => {
  test("a regression scan error blocks before the main scan", async () => {
    const world = await makeWorld({
      regression: () => ({ code: 7, stdout: "", stderr: "invalid configuration file" }),
    });
    const r = await deterministicTools.evaluate(evalCtx(world));
    expect(r.state).toBe("blocked");
    expect(r.gap).toMatch(/^the regression scan failed: .*invalid configuration file/);
    expect(scanCalls(world)).toHaveLength(1);
  });

  test("a regression case Semgrep did not scan blocks and points at the extension", async () => {
    const world = await makeWorld({ regression: () => semgrepOut([], [PATHS.shouldMatch]) });
    const r = await deterministicTools.evaluate(evalCtx(world));
    expect(r.state).toBe("blocked");
    expect(r.gap).toBe(`semgrep did not scan the regression case ${PATHS.shouldNotMatch}`);
    expect(r.interpreted.join(" ")).toMatch(/extensions\[0\]/);
  });
});
