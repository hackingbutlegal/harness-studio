import type { Summary, SummaryRow } from "@/lib/report/summary";

export type NextAction = "build" | "evaluate" | "fix";

type ActionInput = { rows: Summary["rows"]; build: { built: number } };

/** True when the register has components and none of them has been checked yet. */
export function nothingCheckedYet(summary: Pick<Summary, "rows">): boolean {
  return summary.rows.length > 0 && summary.rows.every((row) => row.ranAt === null);
}

/**
 * Built components whose last check did not report established: failed, blocked or not
 * established. These are what a retry re-runs; a not-needed component has nothing to retry.
 */
export function unresolvedComponents(rows: readonly SummaryRow[]): string[] {
  return rows
    .filter((row) => row.built && row.state !== "established" && row.state !== "not-needed")
    .map((row) => row.component);
}

/**
 * What the dashboard points at next: build when nothing is built, evaluate when something is
 * built but no check has run, otherwise fix the top gap.
 */
export function nextAction(summary: ActionInput): NextAction {
  if (summary.build.built === 0) return "build";
  return nothingCheckedYet(summary) ? "evaluate" : "fix";
}
