import { describe, expect, test } from "vitest";

import type { SummaryRow } from "@/lib/report/summary";
import { nothingCheckedYet } from "@/ui/next-action";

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
