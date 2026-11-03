import { describe, expect, test } from "vitest";

import type { BaselineRecord, ComparisonRecord } from "@/lib/baseline/record";
import type { ComponentState, ResultRecord } from "@/lib/evidence/record";
import { QUALITY_NOT_MEASURED } from "@/lib/report/baseline-delta";
import {
  BASELINE_NOT_MEASURED,
  dependentsOf,
  orderByDependencies,
  summarize,
  type ComponentNode,
  type SummaryEntry,
} from "@/lib/report/summary";
import { renderReportMarkdown } from "@/lib/report/render";

const LV: ComponentNode = { name: "lv", title: "Local Validation", dependsOn: [] };
const OI: ComponentNode = { name: "oi", title: "Interfaces", dependsOn: ["lv"] };
const CM: ComponentNode = { name: "cm", title: "Context", dependsOn: [] };

function result(component: string, state: ComponentState, gap: string | null): ResultRecord {
  return {
    component,
    state,
    observed: [],
    interpreted: [],
    openQuestions: [],
    limit: "l",
    evidencePaths: [],
    gap,
    ranAt: "2026-10-27T12:00:00.000Z",
    targetRevision: "abc",
  };
}

function entry(node: ComponentNode, r: ResultRecord | null, missing: string[] = []) {
  return { node, missing, result: r } satisfies SummaryEntry;
}

describe("orderByDependencies", () => {
  test("puts a dependency before its dependent and keeps input order otherwise", () => {
    expect(orderByDependencies([OI, CM, LV]).map((n) => n.name)).toEqual(["cm", "lv", "oi"]);
  });

  test("refuses an unknown dependency", () => {
    expect(() => orderByDependencies([OI])).toThrow("oi depends on unknown component lv");
  });

  test("refuses a cycle", () => {
    const a = { name: "a", title: "A", dependsOn: ["b"] };
    const b = { name: "b", title: "B", dependsOn: ["a"] };
    expect(() => orderByDependencies([a, b])).toThrow("cycle among: a, b");
  });
});

describe("dependentsOf", () => {
  test("follows transitive dependents", () => {
    const top = { name: "top", title: "T", dependsOn: ["oi"] };
    expect(dependentsOf("lv", [LV, OI, CM, top])).toEqual(["oi", "top"]);
    expect(dependentsOf("cm", [LV, OI, CM, top])).toEqual([]);
  });
});

describe("summarize", () => {
  test("reports not built, not evaluated and evaluation errors as not-established", () => {
    const s = summarize([
      entry(LV, null, ["scripts/lab-up.sh"]),
      entry(OI, null),
      { node: CM, missing: [], result: null, error: "boom" },
    ]);
    expect(s.rows.map((r) => [r.state, r.gap, r.built])).toEqual([
      ["not-established", "not built: scripts/lab-up.sh", false],
      ["not-established", "built but not evaluated yet", true],
      ["not-established", "evaluation error: boom", true],
    ]);
    expect(s.tuple["not-established"]).toBe(3);
    expect(s.baseline).toBe(BASELINE_NOT_MEASURED);
  });

  test("ranks the most depended-on gap first, ahead of a more severe leaf gap", () => {
    const s = summarize([
      entry(LV, result("lv", "blocked", "db down")),
      entry(OI, result("oi", "established", null)),
      entry(CM, result("cm", "failed", "filter cut the answer")),
    ]);
    expect(s.topGap).toEqual({
      component: "lv",
      state: "blocked",
      gap: "db down",
      dependents: ["oi"],
    });
    expect(s.rows[1]?.unprovenDependencies).toEqual(["lv"]);
  });

  test("ranks by severity among equally depended-on gaps", () => {
    const x = { name: "x", title: "X", dependsOn: [] };
    const s = summarize([
      entry(CM, result("cm", "not-established", "jq missing")),
      entry(x, result("x", "failed", "drift")),
    ]);
    expect(s.topGap?.component).toBe("x");
  });

  test("has no top gap when everything is established or not needed", () => {
    const s = summarize([
      entry(LV, result("lv", "established", null)),
      entry(CM, result("cm", "not-needed", null)),
    ]);
    expect(s.topGap).toBeNull();
    expect(s.tuple).toEqual({
      established: 1,
      blocked: 0,
      failed: 0,
      "not-established": 0,
      "not-needed": 1,
    });
  });
});

describe("renderReportMarkdown", () => {
  test("renders the table, tuple, top gap with dependents and the baseline line", () => {
    const s = summarize([
      entry(LV, result("lv", "blocked", "normal op | 500\nretry")),
      entry(OI, result("oi", "established", null)),
    ]);
    const md = renderReportMarkdown(
      { targetId: "t", label: "Demo", ranAt: "2026-10-27T12:00:00.000Z", targetRevision: "abc" },
      s,
    );
    expect(md).toContain("# Evaluation: Demo (t)");
    expect(md).toContain("| Local Validation | blocked | normal op \\| 500 retry |");
    expect(md).toContain("| Interfaces | established | - (depends on lv, not established) |");
    expect(md).toContain("Tuple: 1 established · 1 blocked · 0 failed");
    expect(md).toContain("1 component depends on it (oi); their checks are unproven");
    expect(md).toContain(BASELINE_NOT_MEASURED);
    expect(md).toContain("- lv: .work/results/lv.json");
  });

  test("states that there is no top gap", () => {
    const s = summarize([entry(LV, result("lv", "established", null))]);
    const md = renderReportMarkdown(
      { targetId: "t", label: "Demo", ranAt: "r", targetRevision: "abc" },
      s,
    );
    expect(md).toContain("None: every component is established or not needed.");
  });

  test("names the rows kept from an earlier run with when they last ran, and only then", () => {
    const s = summarize([
      entry(LV, result("lv", "established", null)),
      entry(OI, result("oi", "failed", "x")),
    ]);
    const header = { targetId: "t", label: "Demo", ranAt: "r", targetRevision: "abc" };
    const kept = renderReportMarkdown({ ...header, skipped: ["lv"] }, s);
    expect(kept).toContain("not_rerun: lv (last ran 2026-10-27T12:00:00.000Z)\n");
    expect(kept).not.toContain("oi (last ran");
    expect(renderReportMarkdown({ ...header, skipped: [] }, s)).not.toContain("not_rerun");
    expect(renderReportMarkdown(header, s)).not.toContain("not_rerun");
  });
});

const inventory = {
  instruction_file: { path: "CLAUDE.md", present: true, marker_blocks: ["lv"] },
  hooks_file: { path: ".claude/settings.json", present: false, events: [], problem: null },
  readiness_script: true,
  threads_index: false,
  ledger_lines: null,
  skills: [],
  components_built: ["lv"],
};
const baseline: BaselineRecord = {
  captured_at: "2026-10-20T08:00:00.000Z",
  target_revision: "0123456789abcdef0123456789abcdef01234567",
  task: "t",
  model_requested: "haiku",
  max_budget_usd: 0.5,
  tools: ["Read", "Glob", "Grep"],
  models: ["claude-haiku-5-5"],
  cost_usd: 0.0123,
  turns: 3,
  tool_calls: [
    { tool_use_id: "a", name: "Read", input: {} },
    { tool_use_id: "b", name: "Grep", input: {} },
  ],
  outcome: "success",
  complete: true,
  inventory,
  prompt: "p",
  structured_output: {},
  result_text: null,
  stream_path: null,
};
const comparison: ComparisonRecord = {
  compared_at: "2026-10-27T09:00:00.000Z",
  target_revision: "abc",
  baseline_captured_at: baseline.captured_at,
  baseline_revision: baseline.target_revision,
  model_requested: "haiku",
  max_budget_usd: 0.5,
  settings_used: "the hooks from .claude/settings.json",
  baseline_run: {
    outcome: "success",
    models: baseline.models,
    cost_usd: 0.0123,
    turns: 3,
    tool_calls: baseline.tool_calls,
  },
  harnessed_run: {
    outcome: "success",
    models: ["claude-haiku-5-5"],
    cost_usd: null,
    turns: 5,
    tool_calls: [{ tool_use_id: "c", name: "Read", input: {} }],
    hooks: [{ hook_name: "SessionStart", event: "SessionStart", exit_code: 0, outcome: "ok" }],
    stream_path: null,
    structured_output: {},
    result_text: null,
  },
  read_threads_index: false,
  read_scripts: [],
  field_diff: [
    { field: "observed", baseline_count: 2, harnessed_count: 3, same: false },
    { field: "what_it_is", baseline_count: 1, harnessed_count: 1, same: true },
  ],
};
describe("baseline delta", () => {
  const entries = () => [
    entry(LV, result("lv", "blocked", "db down")),
    entry(CM, null, ["CLAUDE.md"]),
  ];

  test("states the baseline, each component's difference and that the rest is not measured", () => {
    const s = summarize(entries(), {
      baseline,
      comparison: null,
      currentRevision: baseline.target_revision,
    });
    expect(s.baseline.split("\n")).toEqual([
      "baseline captured 2026-10-20 at revision 0123456 (same as now) with claude-haiku-5-5, " +
        "2 tool calls, $0.0123",
      "1 components unchanged since the baseline (none built)",
      "Local Validation: at baseline built; now blocked",
      "harnessed re-run: not measured (no comparison against this baseline has been run)",
      QUALITY_NOT_MEASURED,
    ]);
  });

  test("folds components whose build state and result did not change into one line", () => {
    const same = [
      entry(LV, result("lv", "established", null)),
      entry(CM, null, ["CLAUDE.md"]),
      entry(OI, null, ["lv"]),
    ];
    const s = summarize(same, { baseline, comparison: null, currentRevision: null });
    expect(s.baseline.split("\n").slice(1, -2)).toEqual([
      "3 components unchanged since the baseline (1 built, 2 not built)",
    ]);
  });

  test("lists a component whose build state differs from the baseline", () => {
    const built = [
      entry(LV, result("lv", "established", null)),
      entry(CM, result("cm", "failed", "x")),
    ];
    const s = summarize(built, { baseline, comparison: null, currentRevision: null });
    expect(s.baseline).toContain("Context: at baseline not built; now failed");
    expect(s.baseline).toContain("1 components unchanged since the baseline (all built)");
  });

  test("states the harnessed re-run's differences", () => {
    const s = summarize(entries(), { baseline, comparison, currentRevision: "f".repeat(40) });
    const lines = s.baseline.split("\n");
    expect(lines[0]).toContain("(different from now)");
    expect(lines.slice(3)).toEqual([
      "harnessed re-run 2026-10-27 (success, settings: the hooks from .claude/settings.json): " +
        "1 tool calls vs 2, cost not reported vs $0.0123, 1 hooks fired, " +
        "read threads/index.md: no, read scripts/: no",
      "survey fields that differ from the baseline: observed",
      QUALITY_NOT_MEASURED,
    ]);
  });

  test("does not compare survey fields when the harnessed re-run gave no answer", () => {
    const errored: ComparisonRecord = {
      ...comparison,
      harnessed_run: { ...comparison.harnessed_run, outcome: "error", structured_output: null },
    };
    const s = summarize(entries(), { baseline, comparison: errored, currentRevision: null });
    const lines = s.baseline.split("\n");
    expect(lines[3]).toContain("harnessed re-run 2026-10-27 (error,");
    expect(lines[4]).toBe(
      "survey fields: not compared (the harnessed re-run ended with error and gave no " +
        "structured answer)",
    );
  });

  test("names an incomplete baseline and an unchecked or unknown revision", () => {
    const incomplete = { ...baseline, complete: false, outcome: "timeout" as const, models: [] };
    const unchecked = summarize(entries(), {
      baseline: incomplete,
      comparison: null,
      currentRevision: null,
    });
    expect(unchecked.baseline.split("\n")[0]).toBe(
      "baseline incomplete: timeout; captured 2026-10-20 at revision 0123456 " +
        "(current revision not checked) with haiku, 2 tool calls, $0.0123",
    );
    const unknown = summarize(entries(), {
      baseline,
      comparison: null,
      currentRevision: "unknown",
    });
    expect(unknown.baseline).toContain("(revision comparison unknown)");
  });

  test("renders every baseline line as a bullet in the report", () => {
    const s = summarize(entries(), { baseline, comparison, currentRevision: null });
    const md = renderReportMarkdown(
      { targetId: "t", label: "Demo", ranAt: "r", targetRevision: "abc" },
      s,
    );
    const section = md.split("## Baseline comparison\n\n")[1]?.split("\n\n## Records")[0];
    expect(section?.split("\n")).toEqual(s.baseline.split("\n").map((l) => `- ${l}`));
  });
});
