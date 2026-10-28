import { describe, expect, test } from "vitest";

import { BadRequestError } from "@/lib/api/errors";
import { deterministicTools } from "@/lib/components/deterministic-tools";
import { getComponent } from "@/lib/components/registry";
import {
  cfgWith,
  evalCtx,
  genCtx,
  makeWorld,
  passingRegression,
  PATHS,
  scanCalls,
  scanRecord,
  semgrepOut,
  SETTINGS,
  SHA,
  type Hit,
  type World,
} from "@/lib/components/deterministic-tools/test-world";
import type { EvalCtx } from "@/lib/components/types";

describe("deterministicTools.plan", () => {
  test("is the registered deterministic-tools component", () => {
    expect(getComponent("deterministic-tools")).toBe(deterministicTools);
    expect(deterministicTools.title).toBe("Deterministic Tools");
    expect(deterministicTools.dependsOn).toEqual([]);
    expect(deterministicTools.evidenceFile).toBe(".work/evidence/deterministic-tools.md");
  });

  test("without a config entry it throws a BadRequestError showing an example", async () => {
    const plan = deterministicTools.plan(genCtx({}, cfgWith(undefined)));
    await expect(plan).rejects.toThrow(BadRequestError);
    await expect(plan).rejects.toThrow(/components\["deterministic-tools"\]/);
    await expect(plan).rejects.toThrow(/Process\.Start.*FromSqlRaw.*ExecuteSqlRaw/);
  });

  test("proposes the instruction block, the rule, both cases and the scan script", async () => {
    const plan = await deterministicTools.plan(genCtx({ "CLAUDE.md": "# Mine\n" }));
    expect(plan.changes.map((c) => c.path)).toEqual([
      "CLAUDE.md",
      ".semgrep/process-and-raw-sql.yml",
      ".semgrep/tests/process-and-raw-sql/should-match.cs",
      ".semgrep/tests/process-and-raw-sql/should-not-match.cs",
      "scripts/scan-process-and-raw-sql.sh",
    ]);
    const [instruction, , shouldMatch, shouldNotMatch] = plan.changes;
    expect(instruction?.after.startsWith("# Mine\n")).toBe(true);
    expect(instruction?.after).toContain("<!-- harness-studio:deterministic-tools -->");
    expect(shouldMatch?.after).toBe(`${SETTINGS.shouldMatch}\n`);
    expect(shouldNotMatch?.after).toBe(`${SETTINGS.shouldNotMatch}\n`);
  });

  test("re-planning on the applied files is a no-op with the same id each time", async () => {
    const files: Record<string, string> = { "CLAUDE.md": "# Mine\n" };
    const first = await deterministicTools.plan(genCtx(files));
    expect((await deterministicTools.plan(genCtx(files))).id).toBe(first.id);
    for (const change of first.changes) files[change.path] = change.after;
    const second = await deterministicTools.plan(genCtx(files));
    for (const change of second.changes) expect(change.before).toBe(change.after);
  });
});

describe("deterministicTools.missing", () => {
  test("names the absent config first", async () => {
    expect(await deterministicTools.missing(genCtx({}, cfgWith(undefined)))).toEqual([
      'components["deterministic-tools"] in the target config (not set; add it on the Generate tab)',
    ]);
  });

  test("lists the marker block and each generated file until the plan is applied", async () => {
    expect(await deterministicTools.missing(genCtx({ "CLAUDE.md": "# Mine\n" }))).toEqual([
      "CLAUDE.md (no deterministic-tools marker block)",
      PATHS.rule,
      PATHS.shouldMatch,
      PATHS.shouldNotMatch,
      PATHS.script,
    ]);
    const world = await makeWorld();
    expect(await deterministicTools.missing(genCtx(world.studio))).toEqual([]);
  });
});

describe("deterministicTools.evaluate before running anything", () => {
  test("a component that is not built is not established and runs no scan", async () => {
    const world = await makeWorld();
    delete world.studio[PATHS.script];
    const r = await deterministicTools.evaluate(evalCtx(world));
    expect(r.state).toBe("not-established");
    expect(r.gap).toBe(`component not built: ${PATHS.script}; run Generate and apply first`);
    expect(r.observed).toEqual([`missing: ${PATHS.script}`]);
    expect(scanCalls(world)).toEqual([]);
    expect(scanRecord(world)["analysis_status"]).toBe("not-run");
    expect(r.targetRevision).toBe(SHA);
    expect(r.ranAt).toBe("2026-10-27T12:00:00.000Z");
  });

  test("a target without the config entry is not established and writes nothing", async () => {
    const cfg = cfgWith(undefined);
    const world = await makeWorld({}, cfg);
    const r = await deterministicTools.evaluate(evalCtx(world, cfg));
    expect(r.state).toBe("not-established");
    expect(r.gap).toMatch(/^component not built: components\["deterministic-tools"\] in the/);
    expect(world.written).toEqual({});
  });

  test("a drifted rule is failed, named, and never handed to semgrep", async () => {
    const world = await makeWorld();
    world.studio[PATHS.rule] = `${world.studio[PATHS.rule] ?? ""}      - pattern: "x"\n`;
    const r = await deterministicTools.evaluate(evalCtx(world));
    expect(r.state).toBe("failed");
    expect(r.gap).toContain(PATHS.rule);
    expect(r.gap).toMatch(/regenerate and apply$/);
    expect(r.observed).toEqual([`drifted: ${PATHS.rule}`]);
    expect(world.calls.some((c) => c.cmd === "semgrep" || c.cmd === "env")).toBe(false);
    expect(world.calls.some((c) => c.cmd === "bash")).toBe(false);
  });

  test("an edited marker block counts as drift", async () => {
    const world = await makeWorld();
    world.studio["CLAUDE.md"] = (world.studio["CLAUDE.md"] ?? "").replace(
      "A match is not a finding.",
      "Every match is a finding.",
    );
    const r = await deterministicTools.evaluate(evalCtx(world));
    expect(r.state).toBe("failed");
    expect(r.gap).toContain("CLAUDE.md (deterministic-tools marker block)");
  });

  test("without semgrep installed the result is not established", async () => {
    const world = await makeWorld({ semgrepInstalled: false });
    const r = await deterministicTools.evaluate(evalCtx(world));
    expect(r.state).toBe("not-established");
    expect(r.gap).toBe("semgrep is not installed; install it and re-run");
    expect(r.observed).toEqual(["semgrep --version exited 1: spawn semgrep ENOENT"]);
    expect(scanCalls(world)).toEqual([]);
    expect(scanRecord(world)).toMatchObject({ analysis_status: "not-run", needs_review: null });
  });
});

const REFUSED = "it is a symlink; refusing to write through it";

/** An eval context whose `writeWorkFile` refuses `rel`, as it does for a symlink under .work/. */
function refusingWrite(world: World, rel: string): EvalCtx {
  const ctx = evalCtx(world);
  const write = ctx.writeWorkFile;
  ctx.writeWorkFile = async (path, content) => {
    if (path === rel) throw new Error(REFUSED);
    return write(path, content);
  };
  return ctx;
}

const MALFORMED =
  'malformed marker block for component "deterministic-tools": expected exactly one ' +
  '"<!-- harness-studio:deterministic-tools -->" … "<!-- /harness-studio:deterministic-tools -->" ' +
  "pair, found 2 open and 1 close";

describe("deterministicTools reports what it cannot save or read", () => {
  test.each([PATHS.regressionRawWork, PATHS.rawWork])(
    "a refused write of .work/%s is not established and names it",
    async (rel) => {
      const world = await makeWorld();
      const r = await deterministicTools.evaluate(refusingWrite(world, rel));
      expect(r.state).toBe("not-established");
      expect(r.gap).toBe(`cannot save .work/${rel}: ${REFUSED}`);
      expect(r.evidencePaths).not.toContain(`/repo_studio/.work/${rel}`);
      expect(scanRecord(world)).toMatchObject({ reason: r.gap, needs_review: null, matches: [] });
    },
  );

  test("a refused write of the scan record is not established and keeps the outcome", async () => {
    const world = await makeWorld();
    const r = await deterministicTools.evaluate(refusingWrite(world, PATHS.recordWork));
    expect(r.state).toBe("not-established");
    expect(r.gap).toBe(`cannot save .work/${PATHS.recordWork}: ${REFUSED}`);
    expect(r.interpreted).toContain("before the save failed, the check ended established");
    expect(r.evidencePaths).toEqual([
      `/repo_studio/.work/${PATHS.regressionRawWork}`,
      `/repo_studio/.work/${PATHS.rawWork}`,
    ]);
  });

  test("a malformed marker block is reported by missing() and evaluate(), not thrown", async () => {
    const world = await makeWorld();
    const open = "<!-- harness-studio:deterministic-tools -->";
    world.studio["CLAUDE.md"] = `${world.studio["CLAUDE.md"] ?? ""}${open}\n`;
    const part = `CLAUDE.md (${MALFORMED}; fix the markers by hand)`;
    expect(await deterministicTools.missing(genCtx(world.studio))).toEqual([part]);
    const r = await deterministicTools.evaluate(evalCtx(world));
    expect(r.state).toBe("not-established");
    expect(r.gap).toBe(`component not built: ${part}; run Generate and apply first`);
    expect(scanCalls(world)).toEqual([]);
  });

  test("a marker block that turns malformed after the build check is drift", async () => {
    const world = await makeWorld();
    const ctx = evalCtx(world);
    const read = ctx.readFile;
    let reads = 0;
    ctx.readFile = async (p) => {
      const content = await read(p);
      if (p !== "CLAUDE.md") return content;
      reads += 1;
      return reads === 1
        ? content
        : `${content ?? ""}<!-- /harness-studio:deterministic-tools -->\n`;
    };
    const r = await deterministicTools.evaluate(ctx);
    expect(r.state).toBe("failed");
    expect(r.gap).toContain(
      'CLAUDE.md (malformed marker block for component "deterministic-tools"',
    );
    expect(scanCalls(world)).toEqual([]);
  });
});

describe("deterministicTools.evaluate before the scan", () => {
  test("a git failure while listing expected files is not established", async () => {
    const world = await makeWorld();
    const ctx = evalCtx(world);
    const run = ctx.run;
    ctx.run = async (cmd, args, opts) =>
      cmd === "git" && args.includes("ls-files")
        ? { code: 128, stdout: "", stderr: "fatal: not a git repository" }
        : run(cmd, args, opts);
    const r = await deterministicTools.evaluate(ctx);
    expect(r.state).toBe("not-established");
    expect(r.gap).toBe(
      "cannot enumerate the expected files: git ls-files exited 128: fatal: not a git repository",
    );
  });

  test("no tracked file with a configured extension means nothing to cover", async () => {
    const world = await makeWorld({ tracked: ["README.md"] });
    const r = await deterministicTools.evaluate(evalCtx(world));
    expect(r.state).toBe("not-established");
    expect(r.gap).toMatch(/nothing to cover/);
    expect(scanCalls(world)).toEqual([]);
  });

  test("a rule that misses its should-match case is failed and the scan never runs", async () => {
    const world = await makeWorld({
      regression: () => semgrepOut([], [PATHS.shouldMatch, PATHS.shouldNotMatch]),
    });
    const r = await deterministicTools.evaluate(evalCtx(world));
    expect(r.state).toBe("failed");
    expect(r.gap).toBe(`the rule does not match its should-match case ${PATHS.shouldMatch}`);
    expect(scanCalls(world)).toHaveLength(1);
  });

  test("a rule that matches its should-not-match case is failed", async () => {
    const world = await makeWorld({
      regression: (w) => {
        const passing = JSON.parse(passingRegression(w).stdout) as { results: Hit[] };
        const wrong = { ...passing.results[0], path: PATHS.shouldNotMatch };
        return semgrepOut([...passing.results, wrong], [PATHS.shouldMatch, PATHS.shouldNotMatch]);
      },
    });
    const r = await deterministicTools.evaluate(evalCtx(world));
    expect(r.state).toBe("failed");
    expect(r.gap).toBe(`the rule matches its should-not-match case ${PATHS.shouldNotMatch}`);
    expect(r.observed).toContain(
      "regression: should-match case matched 1 times; should-not-match case matched 1 times",
    );
  });
});
