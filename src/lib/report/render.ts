import { oneLine } from "@/lib/evidence/record";
import type { Summary, TopGap } from "@/lib/report/summary";

export interface ReportHeader {
  targetId: string;
  label: string;
  ranAt: string;
  targetRevision: string;
  /** Components this run did not re-run; their rows come from an earlier run. */
  skipped?: readonly string[];
}

function cell(text: string): string {
  return oneLine(text).replaceAll("|", "\\|");
}

function topGapText(top: TopGap | null): string {
  if (top === null) {
    return "None: every component is established or not needed.";
  }
  const base = `${top.component} is ${top.state}: ${oneLine(top.gap)}`;
  if (top.dependents.length === 0) return base;
  const count = top.dependents.length;
  const noun = count === 1 ? "component depends" : "components depend";
  return (
    `${base}. ${count} ${noun} on it (${top.dependents.join(", ")}); their checks are ` +
    "unproven until it is fixed."
  );
}

function recordLines(summary: Summary): string[] {
  const evaluated = summary.rows.filter((row) => row.ranAt !== null);
  if (evaluated.length === 0) return ["- (none: no component was evaluated)"];
  return evaluated.map((row) => `- ${row.component}: .work/results/${row.component}.json`);
}

/** The `not_rerun:` line naming each kept row and when it last ran; none when nothing was kept. */
function notRerunLines(header: ReportHeader, summary: Summary): string[] {
  const skipped = header.skipped ?? [];
  if (skipped.length === 0) return [];
  const kept = summary.rows
    .filter((row) => skipped.includes(row.component))
    .map((row) => `${row.component} (last ran ${row.ranAt ?? "unknown"})`);
  return [`not_rerun: ${oneLine(kept.join(", "))}`];
}

/** Returns the `1 established · 2 blocked · ...` line for a state tuple. */
export function tupleLine(tuple: Summary["tuple"]): string {
  return Object.entries(tuple)
    .map(([state, count]) => `${count} ${state}`)
    .join(" · ");
}

/**
 * Renders the evaluation report written to `.work/evaluation-YYYY-MM-DD.md`.
 *
 * Text from result records is included verbatim on one line, never interpreted.
 */
export function renderReportMarkdown(header: ReportHeader, summary: Summary): string {
  const rows = summary.rows.map((row) => {
    const dependsNote =
      row.unprovenDependencies.length === 0
        ? ""
        : ` (depends on ${row.unprovenDependencies.join(", ")}, not established)`;
    return `| ${cell(row.title)} | ${row.state} | ${cell((row.gap ?? "-") + dependsNote)} |`;
  });
  return [
    `# Evaluation: ${oneLine(header.label)} (${oneLine(header.targetId)})`,
    "",
    `ran_at: ${oneLine(header.ranAt)}`,
    `target_revision: ${oneLine(header.targetRevision)}`,
    ...notRerunLines(header, summary),
    "",
    "## State",
    "",
    "| Component | State | Gap |",
    "| --- | --- | --- |",
    ...rows,
    "",
    `Tuple: ${tupleLine(summary.tuple)}`,
    "",
    "## Top gap",
    "",
    topGapText(summary.topGap),
    "",
    "## Baseline comparison",
    "",
    ...summary.baseline.split("\n").map((line) => `- ${oneLine(line)}`),
    "",
    "## Records",
    "",
    ...recordLines(summary),
    "",
  ].join("\n");
}
