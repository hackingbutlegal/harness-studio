import { describe, expect, test } from "vitest";

import type { SummaryRow } from "@/lib/report/summary";
import { nextAction, nothingCheckedYet, unresolvedComponents } from "@/ui/next-action";

const row = (ranAt: string | null) => ({ ranAt }) as SummaryRow;

describe("unresolvedComponents", () => {
  const stateRow = (component: string, state: SummaryRow["state"], built = true) =>
    ({ component, state, built }) as SummaryRow;

  test("lists built components that are failed, blocked or not established, in order", () => {
    const rows = [
      stateRow("a", "established"),
      stateRow("b", "failed"),
      stateRow("c", "blocked"),
      stateRow("d", "not-established"),
      stateRow("e", "not-needed"),
      stateRow("f", "failed", false),
    ];
    expect(unresolvedComponents(rows)).toEqual(["b", "c", "d"]);
  });

  test("is empty when every built component is established", () => {
    expect(unresolvedComponents([stateRow("a", "established")])).toEqual([]);
  });
});

describe("nothingCheckedYet", () => {
  test("is true when no row has a check time", () => {
    expect(nothingCheckedYet({ rows: [row(null), row(null)] })).toBe(true);
  });

  test("is false once any row has run", () => {
    expect(nothingCheckedYet({ rows: [row(null), row("2026-11-01T10:00:00Z")] })).toBe(false);
  });

  test("is false when there are no rows", () => {
    expect(nothingCheckedYet({ rows: [] })).toBe(false);
  });
});

describe("nextAction", () => {
  test("is build when nothing is built, even though nothing has run", () => {
    expect(nextAction({ rows: [row(null)], build: { built: 0 } })).toBe("build");
  });

  test("is evaluate when something is built and no check has run", () => {
    expect(nextAction({ rows: [row(null), row(null)], build: { built: 1 } })).toBe("evaluate");
  });

  test("is fix once any check has run", () => {
    expect(nextAction({ rows: [row("2026-11-01T10:00:00Z")], build: { built: 1 } })).toBe("fix");
  });
});
