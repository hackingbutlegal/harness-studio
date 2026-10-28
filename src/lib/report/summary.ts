/**
 * The evaluation summary: per-component rows in dependency order, the state tuple, the single
 * top gap and the baseline comparison. Pure functions over component metadata and results,
 * so the dashboard and the written report always agree.
 */
import type { BaselineRecord, ComparisonRecord } from "@/lib/baseline/record";
import { COMPONENT_STATES, type ComponentState, type ResultRecord } from "@/lib/evidence/record";
import { baselineDelta } from "@/lib/report/baseline-delta";

export { BASELINE_NOT_MEASURED } from "@/lib/report/baseline-delta";

export interface ComponentNode {
  name: string;
  title: string;
  dependsOn: readonly string[];
}

export interface SummaryEntry {
  node: ComponentNode;
  /** What the component's `plan` would write that the repo lacks; empty means built. */
  missing: string[];
  result: ResultRecord | null;
  /** Set when evaluating or reading the component failed inside the app. */
  error?: string;
}

export interface SummaryRow {
  component: string;
  title: string;
  state: ComponentState;
  gap: string | null;
  built: boolean;
  ranAt: string | null;
  /** Direct dependencies whose state is not `established`. */
  unprovenDependencies: string[];
}

export interface TopGap {
  component: string;
  state: ComponentState;
  gap: string;
  /** Every component that depends on this one, directly or transitively. */
  dependents: string[];
}

export interface Summary {
  rows: SummaryRow[];
  tuple: Record<ComponentState, number>;
  topGap: TopGap | null;
  /** The baseline lines, joined with newlines; see `baselineDelta`. */
  baseline: string;
}

/** The verified baseline records the summary compares against. */
export interface BaselineInput {
  baseline: BaselineRecord | null;
  comparison: ComparisonRecord | null;
  /** The target's revision now, or null when it was not checked. */
  currentRevision: string | null;
}

const SEVERITY: Partial<Record<ComponentState, number>> = {
  failed: 0,
  blocked: 1,
  "not-established": 2,
};

/**
 * Orders components so each comes after everything it depends on; ties keep input order.
 *
 * Throws:
 *   Error naming the component when a dependency is unknown or the graph has a cycle.
 */
export function orderByDependencies<T extends ComponentNode>(nodes: readonly T[]): T[] {
  const names = new Set(nodes.map((n) => n.name));
  for (const node of nodes) {
    const unknown = node.dependsOn.find((dep) => !names.has(dep));
    if (unknown !== undefined) {
      throw new Error(`component ${node.name} depends on unknown component ${unknown}`);
    }
  }
  const ordered: T[] = [];
  const placed = new Set<string>();
  while (ordered.length < nodes.length) {
    const next = nodes.find((n) => !placed.has(n.name) && n.dependsOn.every((d) => placed.has(d)));
    if (next === undefined) {
      const stuck = nodes.filter((n) => !placed.has(n.name)).map((n) => n.name);
      throw new Error(`component dependency cycle among: ${stuck.join(", ")}`);
    }
    ordered.push(next);
    placed.add(next.name);
  }
  return ordered;
}

/** Returns every component that depends on `name`, directly or transitively, in input order. */
export function dependentsOf(name: string, nodes: readonly ComponentNode[]): string[] {
  const found = new Set<string>();
  let frontier = [name];
  while (frontier.length > 0) {
    const next = nodes
      .filter((n) => !found.has(n.name) && n.dependsOn.some((d) => frontier.includes(d)))
      .map((n) => n.name);
    for (const dependent of next) found.add(dependent);
    frontier = next;
  }
  return nodes.map((n) => n.name).filter((n) => found.has(n));
}

function rowState(entry: SummaryEntry): { state: ComponentState; gap: string | null } {
  if (entry.error !== undefined) {
    return { state: "not-established", gap: `evaluation error: ${entry.error}` };
  }
  if (entry.missing.length > 0) {
    return { state: "not-established", gap: `not built: ${entry.missing.join(", ")}` };
  }
  if (entry.result === null) {
    return { state: "not-established", gap: "built but not evaluated yet" };
  }
  return { state: entry.result.state, gap: entry.result.gap };
}

function toRows(entries: readonly SummaryEntry[]): SummaryRow[] {
  const states = new Map<string, ComponentState>();
  const rows = entries.map((entry) => {
    const { state, gap } = rowState(entry);
    states.set(entry.node.name, state);
    return {
      component: entry.node.name,
      title: entry.node.title,
      state,
      gap,
      built: entry.missing.length === 0,
      ranAt: entry.error === undefined ? (entry.result?.ranAt ?? null) : null,
      unprovenDependencies: [] as string[],
    };
  });
  for (const [index, row] of rows.entries()) {
    const deps = entries[index]?.node.dependsOn ?? [];
    row.unprovenDependencies = deps.filter((dep) => states.get(dep) !== "established");
  }
  return rows;
}

/**
 * Picks the largest honest gap on the most depended-on component: rows that are not
 * `established` or `not-needed`, ranked by transitive dependents, then severity
 * (failed, blocked, not-established), then dependency order.
 */
export function rankTopGap(rows: readonly SummaryRow[], nodes: readonly ComponentNode[]) {
  const candidates = rows
    .map((row, index) => ({ row, index, severity: SEVERITY[row.state] }))
    .filter((c): c is typeof c & { severity: number } => c.severity !== undefined)
    .map((c) => ({ ...c, dependents: dependentsOf(c.row.component, nodes) }));
  candidates.sort(
    (a, b) =>
      b.dependents.length - a.dependents.length || a.severity - b.severity || a.index - b.index,
  );
  const top = candidates[0];
  if (top === undefined) return null;
  const { row, dependents } = top;
  return { component: row.component, state: row.state, gap: row.gap ?? row.state, dependents };
}

/**
 * Summarizes one target's components.
 *
 * Args:
 *   entries: One entry per component, already in dependency order.
 *   input: The verified baseline and comparison; omitted means no baseline.
 *
 * Returns:
 *   Rows in the same order, the count per state, the top gap (null when every component is
 *   established or not needed) and the baseline lines.
 */
export function summarize(
  entries: readonly SummaryEntry[],
  input: BaselineInput = { baseline: null, comparison: null, currentRevision: null },
): Summary {
  const rows = toRows(entries);
  const tuple = Object.fromEntries(COMPONENT_STATES.map((s) => [s, 0])) as Record<
    ComponentState,
    number
  >;
  for (const row of rows) tuple[row.state] += 1;
  const nodes = entries.map((e) => e.node);
  const baseline = baselineDelta(rows, input.baseline, input.comparison, input.currentRevision);
  return { rows, tuple, topGap: rankTopGap(rows, nodes), baseline };
}
