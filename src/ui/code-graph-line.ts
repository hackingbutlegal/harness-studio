/** Pure helpers for the dashboard's code graph line. */
import type { CodeGraphView } from "@/lib/settings-proposal/code-graph/status";

function short(sha: string | null): string {
  return sha === null || sha === "unknown" ? "unknown" : sha.slice(0, 7);
}

function count(value: number | null, unit: string): string {
  return value === null ? `unknown ${unit}` : `${value.toLocaleString("en-US")} ${unit}`;
}

/**
 * One line for the target header: `current at abc1234, 2,607 symbols, 140 flows`,
 * `stale: indexed abc1234, repo at def5678`, or `not indexed` (with the reason when an
 * index record exists but cannot be read).
 */
export function codeGraphLine(view: CodeGraphView): string {
  if (view.status === "current") {
    const counts = `${count(view.nodes, "symbols")}, ${count(view.processes, "flows")}`;
    return `current at ${short(view.indexedCommit)}, ${counts}`;
  }
  if (view.status === "stale") {
    return `stale: indexed ${short(view.indexedCommit)}, repo at ${short(view.headCommit)}`;
  }
  return view.reason === null ? "not indexed" : `not indexed (${view.reason})`;
}
