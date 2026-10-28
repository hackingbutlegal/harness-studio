import { describe, expect, test } from "vitest";

import type { ComponentState, ResultRecord } from "@/lib/evidence/record";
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
});
