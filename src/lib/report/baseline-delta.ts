/**
 * The baseline lines of the summary: what the preserved baseline recorded, how each
 * component's state differs from it, and what the harnessed re-run observed. It states
 * differences only; it never claims an improvement.
 */
import type { BaselineRecord, ComparisonRecord } from "@/lib/baseline/record";
import { oneLine } from "@/lib/evidence/record";
import type { SummaryRow } from "@/lib/report/summary";

export const BASELINE_NOT_MEASURED =
  "not measured: no preserved baseline exists for this target, so no claim here is compared " +
  "against one";

export const QUALITY_NOT_MEASURED =
  "whether the harness made the survey more correct or more useful: not measured";

const NO_COMPARISON =
  "harnessed re-run: not measured (no comparison against this baseline has been run)";

function cost(value: number | null): string {
  return value === null ? "cost not reported" : `$${value.toFixed(4)}`;
}

function modelsOf(record: { models: string[]; model_requested: string }): string {
  return record.models.length > 0 ? record.models.join(", ") : record.model_requested;
}

function revisionNote(revision: string, current: string | null): string {
  if (current === null) return "current revision not checked";
  if (revision === "unknown" || current === "unknown") return "revision comparison unknown";
  return revision === current ? "same as now" : "different from now";
}

function headline(baseline: BaselineRecord, currentRevision: string | null): string {
  const lead = baseline.complete
    ? "baseline captured"
    : `baseline incomplete: ${baseline.outcome}; captured`;
  return (
    `${lead} ${baseline.captured_at.slice(0, 10)} at revision ` +
    `${baseline.target_revision.slice(0, 7)} (${revisionNote(baseline.target_revision, currentRevision)}) ` +
    `with ${modelsOf(baseline)}, ${baseline.tool_calls.length} tool calls, ${cost(baseline.cost_usd)}`
  );
}

function componentLine(row: SummaryRow, built: readonly string[]): string {
  const then = built.includes(row.component) ? "built" : "not built";
  const now = row.built ? row.state : `${row.state} (not built)`;
  return `${oneLine(row.title)}: at baseline ${then}; now ${now}`;
}

function changed(row: SummaryRow, built: readonly string[]): boolean {
  if (built.includes(row.component) !== row.built) return true;
  return row.built && row.state !== "established";
}

function componentLines(rows: readonly SummaryRow[], built: readonly string[]): string[] {
  const differing = rows.filter((row) => changed(row, built));
  const same = rows.filter((row) => !differing.includes(row));
  const lines = differing.map((row) => componentLine(row, built));
  if (same.length === 0) return lines;
  const builtCount = same.filter((row) => row.built).length;
  const what =
    builtCount === same.length
      ? "all built"
      : builtCount === 0
        ? "none built"
        : `${builtCount} built, ${same.length - builtCount} not built`;
  return [`${same.length} components unchanged since the baseline (${what})`, ...lines];
}

function fieldsLine(c: ComparisonRecord): string {
  if (c.harnessed_run.structured_output === null) {
    return (
      `survey fields: not compared (the harnessed re-run ended with ${c.harnessed_run.outcome} ` +
      "and gave no structured answer)"
    );
  }
  const differing = c.field_diff.filter((d) => !d.same).map((d) => d.field);
  return differing.length === 0
    ? "survey fields: all identical to the baseline"
    : `survey fields that differ from the baseline: ${differing.join(", ")}`;
}

function comparisonLines(c: ComparisonRecord): string[] {
  const h = c.harnessed_run;
  const b = c.baseline_run;
  return [
    `harnessed re-run ${c.compared_at.slice(0, 10)} (${h.outcome}, settings: ${oneLine(c.settings_used)}): ` +
      `${h.tool_calls.length} tool calls vs ${b.tool_calls.length}, ` +
      `${cost(h.cost_usd)} vs ${cost(b.cost_usd)}, ${h.hooks.length} hooks fired, ` +
      `read threads/index.md: ${c.read_threads_index ? "yes" : "no"}, ` +
      `read scripts/: ${c.read_scripts.length > 0 ? c.read_scripts.join(", ") : "no"}`,
    fieldsLine(c),
  ];
}

/**
 * Builds the baseline lines.
 *
 * Args:
 *   rows: The summary rows, for each component's current state.
 *   baseline: The verified baseline, or null when none is preserved.
 *   comparison: The verified comparison against that baseline, or null.
 *   currentRevision: The target's revision now, or null when it was not checked.
 *
 * Returns:
 *   Lines joined with newlines; the single not-measured sentence when there is no baseline.
 */
export function baselineDelta(
  rows: readonly SummaryRow[],
  baseline: BaselineRecord | null,
  comparison: ComparisonRecord | null,
  currentRevision: string | null,
): string {
  if (baseline === null) return BASELINE_NOT_MEASURED;
  const built = baseline.inventory.components_built;
  return [
    headline(baseline, currentRevision),
    ...componentLines(rows, built),
    ...(comparison === null ? [NO_COMPARISON] : comparisonLines(comparison)),
    QUALITY_NOT_MEASURED,
  ].join("\n");
}
