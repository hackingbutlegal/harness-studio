import { describe, expect, test } from "vitest";

import type { SummaryRow } from "@/lib/report/summary";
import { nextAction, nothingCheckedYet } from "@/ui/next-action";

const row = (ranAt: string | null) => ({ ranAt }) as SummaryRow;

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
