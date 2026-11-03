import type { Summary } from "@/lib/report/summary";

/** True when the register has components and none of them has been checked yet. */
export function nothingCheckedYet(summary: Pick<Summary, "rows">): boolean {
  return summary.rows.length > 0 && summary.rows.every((row) => row.ranAt === null);
}
