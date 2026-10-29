import { describe, expect, test } from "vitest";

import { skills } from "@/lib/components/skills";
import {
  cfgWith,
  costAbortDoc,
  evalCalls,
  evalCtx,
  makeWorld,
  passDoc,
  SETTINGS,
  SHA,
  SKILL_FILE,
  withCaseFailed,
  WORK_DIR,
  type EvalDoc,
} from "@/lib/components/skills/test-world";

const NO_RUN = "no eval was run";

async function check(
  overrides: Parameters<typeof makeWorld>[0] = {},
  available = true,
  cfg = cfgWith(SETTINGS),
) {
  const world = await makeWorld(overrides, cfg);
  const record = await skills.evaluate(evalCtx(world, cfg, available));
  return { world, record };
}

function docWorld(doc: EvalDoc, code = 0) {
  return { eval: { code, stderr: "", result: JSON.stringify(doc) } };
}

describe("skills.evaluate: observed", () => {
  test("established when the skill fired on the request and not on the unrelated one", async () => {
    const { record, world } = await check();
    expect(record.state).toBe("established");
    expect(record.gap).toBeNull();
    expect(record.component).toBe("skills");
    expect(record.targetRevision).toBe(SHA);
    expect(record.ranAt).toBe("2026-10-27T12:00:00.000Z");
    expect(record.observed.join("\n")).toContain("case should-trigger: score 1; skill-used passed");
    expect(record.observed.join("\n")).toContain(
      "case should-not-trigger: score 1; skill-unused passed",
    );
    expect(record.observed.join("\n")).toContain("cost 0.0050 USD");
    expect(record.limit).toContain("not that the procedure is followed");
    for (const line of record.observed) expect(line.length).toBeLessThanOrEqual(500);
    expect(evalCalls(world)).toHaveLength(1);
  });

  test("runs claude plugin eval on the scaffolded plugin with the policy's model", async () => {
    const { world } = await check();
    const [call] = evalCalls(world);
    expect(call?.args).toEqual([
      "plugin",
      "eval",
      "/repo_studio/.work/skills-eval/plugin",
      "--json",
      "/repo_studio/.work/skills-eval/result.json",
      "--trust-plugin",
      "--no-publish",
      "--runs",
      "1",
      "--max-cost-usd",
      "2",
      "--ablation",
      "none",
      "--model",
      "haiku",
    ]);
    expect(call?.timeoutMs).toBe(600_000);
  });

  test("passes the configured runs and cost ceiling", async () => {
    const cfg = cfgWith({ ...SETTINGS, runs: 3, maxCostUsd: 0.4 });
    const { world } = await check({}, true, cfg);
    const args = evalCalls(world)[0]?.args ?? [];
    expect(args[args.indexOf("--runs") + 1]).toBe("3");
    expect(args[args.indexOf("--max-cost-usd") + 1]).toBe("0.4");
  });

  test("scaffolds an exact copy of the repo skill and writes the evidence files", async () => {
    const { world, record } = await check();
    expect(world.written["skills-eval/plugin/skills/handoff-bundle/SKILL.md"]).toBe(
      world.files[SKILL_FILE],
    );
    expect(world.written["skills-eval/plugin/evals/should-trigger/prompt.md"]).toContain(
      SETTINGS.shouldTrigger,
    );
    const summary = JSON.parse(world.written["skills-eval/check.json"] ?? "{}");
    expect(summary).toMatchObject({ skill: "handoff-bundle", state: "established", exitCode: 0 });
    expect(record.evidencePaths).toContain("/repo_studio/.work/skills-eval/result.json");
    expect(record.evidencePaths).toContain("/repo_studio/.work/skills-eval/check.json");
    expect(record.evidencePaths).toContain(
      "/repo_studio/.work/skills-eval/plugin/.claude-plugin/plugin.json",
    );
  });

  test("a stale result from an earlier run is not read when this run writes none", async () => {
    const world = await makeWorld({ eval: { code: 0, stderr: "", result: undefined } });
    world.written["skills-eval/result.json"] = JSON.stringify(passDoc());
    const record = await skills.evaluate(evalCtx(world));
    expect(record.state).toBe("not-established");
  });

  test("evals from the studio folder's .work, names it in the limit, leaves the repo alone", async () => {
    const world = await makeWorld();
    const target = JSON.stringify(world.target);
    const { record } = { record: await skills.evaluate(evalCtx(world)) };
    expect(evalCalls(world)[0]?.cwd).toBe(`${WORK_DIR}/skills-eval`);
    expect(record.limit).toMatch(
      /\. Proved from \/repo_studio with the repo added; start Claude Code there to get the same behaviour\.$/,
    );
    expect(JSON.stringify(world.target)).toBe(target);
  });
});

describe("skills.evaluate: failed", () => {
  test("the skill did not trigger on its request", async () => {
    const { record } = await check(docWorld(withCaseFailed("should-trigger"), 1));
    expect(record.state).toBe("failed");
    expect(record.gap).toContain("did not trigger on the should-trigger request");
    expect(record.gap).not.toContain("unrelated");
  });

  test("the skill fired on the unrelated request", async () => {
    const { record } = await check(docWorld(withCaseFailed("should-not-trigger"), 1));
    expect(record.state).toBe("failed");
    expect(record.gap).toContain("fired on the unrelated should-not-trigger request");
  });

  test("both problems are named", async () => {
    const doc = withCaseFailed("should-trigger");
    doc.cases = [
      ...doc.cases.filter((c) => c.name === "should-trigger"),
      withCaseFailed("should-not-trigger").cases[0]!,
    ];
    const { record } = await check(docWorld(doc, 1));
    expect(record.state).toBe("failed");
    expect(record.gap).toContain("did not trigger");
    expect(record.gap).toContain("fired on the unrelated");
  });

  test("a spent turn budget after the skill fired does not fail an otherwise passing case", async () => {
    const doc = passDoc();
    const run = doc.cases.find((c) => c.name === "should-trigger")?.arms.with[0];
    expect(run?.["error"]).toMatch(/maximum number of turns/);
    const { record } = await check(docWorld(doc));
    expect(record.state).toBe("established");
  });

  test("a SKILL.md edited after it was applied fails without running the eval", async () => {
    const world = await makeWorld();
    world.files[SKILL_FILE] = `${world.files[SKILL_FILE] ?? ""}\nAlways send the bundle.\n`;
    const record = await skills.evaluate(evalCtx(world));
    expect(record.state).toBe("failed");
    expect(record.observed[0]).toContain(`${SKILL_FILE} on disk differs`);
    expect(evalCalls(world)).toHaveLength(0);
    expect(Object.keys(world.written)).toEqual([]);
  });

  test("an edited marker block fails too", async () => {
    const world = await makeWorld();
    world.files["CLAUDE.md"] = (world.files["CLAUDE.md"] ?? "").replace("a procedure", "a tool");
    const record = await skills.evaluate(evalCtx(world));
    expect(record.state).toBe("failed");
    expect(record.gap).toContain("CLAUDE.md");
  });
});

describe("skills.evaluate: blocked", () => {
  test("a cost-ceiling abort (exit 2) is blocked and keeps stderr and the partial cases", async () => {
    const stderr = "cost ceiling of 0.001 USD reached; stopping";
    const { record } = await check({
      eval: { code: 2, stderr, result: JSON.stringify(costAbortDoc()) },
    });
    expect(record.state).toBe("blocked");
    expect(record.interpreted[0]).toContain("cost ceiling (exit 2)");
    expect(record.observed.join("\n")).toContain(stderr);
    expect(record.observed.join("\n")).toContain("case should-not-trigger: score 1");
    expect(record.gap).toContain("evaluate again");
  });

  test("a partial document is blocked even when the cases it holds passed", async () => {
    const { record } = await check(docWorld(costAbortDoc(), 0));
    expect(costAbortDoc()["partial"]).toBe(true);
    expect(record.state).toBe("blocked");
    expect(record.interpreted[0]).toContain("cost_ceiling");
  });

  test("a result-less run is not-established on exit 1 and blocked on a timeout", async () => {
    const { record } = await check({
      eval: { code: 1, stderr: "spawn claude ENOENT", result: undefined },
    });
    expect(record.state).toBe("not-established");
    const timeout = await check({
      eval: { code: 124, stderr: "[runner] timed out", result: undefined },
    });
    expect(timeout.record.state).toBe("blocked");
    expect(timeout.record.observed.join("\n")).toContain("[runner] timed out");
  });

  test("a run that errored for another reason is not blamed on the skill", async () => {
    const doc = withCaseFailed("should-trigger");
    const run = doc.cases.find((c) => c.name === "should-trigger")?.arms.with[0];
    if (run !== undefined) run["error"] = "exit 1: Invalid API key";
    const { record } = await check(docWorld(doc, 1));
    expect(record.state).toBe("blocked");
    expect(record.interpreted[0]).toContain("Invalid API key");
  });
});

describe("skills.evaluate: not-established", () => {
  test.each([
    ["garbage", "this is not json"],
    ["empty", ""],
    ["wrong shape", JSON.stringify({ schemaVersion: 1, cases: "none" })],
    ["a newer schema", JSON.stringify({ ...passDoc(), schemaVersion: 2 })],
  ])("an unusable result file (%s)", async (_label, result) => {
    const { record } = await check({ eval: { code: 0, stderr: "", result } });
    expect(record.state).toBe("not-established");
    expect(record.interpreted[0]).toContain("no usable eval result");
    expect(record.limit).toContain("nothing is claimed");
  });

  test("a result missing one of the two cases", async () => {
    const doc = passDoc();
    doc.cases = doc.cases.filter((c) => c.name === "should-trigger");
    const { record } = await check(docWorld(doc));
    expect(record.state).toBe("not-established");
    expect(record.gap).toContain("lacks the should-trigger or should-not-trigger case");
  });

  test("Claude Code unavailable runs nothing", async () => {
    const { record, world } = await check({}, false);
    expect(record.state).toBe("not-established");
    expect(record.gap).toContain("Claude Code is unavailable: claude is not installed");
    expect(record.limit).toContain(NO_RUN);
    expect(evalCalls(world)).toHaveLength(0);
  });

  test("not built lists each missing part", async () => {
    const world = await makeWorld({}, cfgWith(SETTINGS), false);
    const record = await skills.evaluate(evalCtx(world));
    expect(record.state).toBe("not-established");
    expect(record.observed).toEqual([
      "missing: CLAUDE.md (no skills marker block)",
      `missing: ${SKILL_FILE}`,
    ]);
    expect(record.gap).toContain("run Generate and apply first");
    expect(evalCalls(world)).toHaveLength(0);
  });

  test("no config entry names the missing config", async () => {
    const cfg = cfgWith(undefined);
    const world = await makeWorld({}, cfg, false);
    const record = await skills.evaluate(evalCtx(world, cfg));
    expect(record.state).toBe("not-established");
    expect(record.gap).toContain('components["skills"]');
  });

  test("settings that break the spec are refused, not run", async () => {
    const cfg = cfgWith({ ...SETTINGS, description: "x".repeat(1025) });
    const world = await makeWorld({}, cfgWith(SETTINGS));
    const record = await skills.evaluate(evalCtx(world, cfg));
    expect(record.state).toBe("not-established");
    expect(record.gap).toContain("settings refused");
    expect(evalCalls(world)).toHaveLength(0);
  });
});
