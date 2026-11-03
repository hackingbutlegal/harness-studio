import type { FileChange } from "@/lib/generation/diff";

/** Whether a planned file is created or rewritten: the manifest word next to its path. */
export type ChangeKind = "new" | "changed";

export interface DiffCounts {
  added: number;
  removed: number;
}

/** Counts the added and removed lines of a unified diff, ignoring the file headers. */
export function diffCounts(diff: string): DiffCounts {
  let added = 0;
  let removed = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) added += 1;
    else if (line.startsWith("-")) removed += 1;
  }
  return { added, removed };
}

/** `new` when the plan creates the file (no content before), else `changed`. */
export function changeKind(changes: readonly FileChange[], path: string): ChangeKind {
  const change = changes.find((c) => c.path === path);
  return change !== undefined && change.before === null ? "new" : "changed";
}

export interface ManifestTotals {
  files: number;
  created: number;
  changed: number;
  added: number;
  removed: number;
}

/** Sums the manifest over every path that has a diff. */
export function manifestTotals(
  changes: readonly FileChange[],
  diffs: Readonly<Record<string, string>>,
): ManifestTotals {
  const totals: ManifestTotals = { files: 0, created: 0, changed: 0, added: 0, removed: 0 };
  for (const [path, diff] of Object.entries(diffs)) {
    const counts = diffCounts(diff);
    totals.files += 1;
    if (changeKind(changes, path) === "new") totals.created += 1;
    else totals.changed += 1;
    totals.added += counts.added;
    totals.removed += counts.removed;
  }
  return totals;
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/**
 * One line over the manifest: how many files, across how many components when grouped, how
 * many are new or changed, and the line counts. The numbers are what the user is about to
 * approve, so they read before any diff is opened.
 */
export function totalsSentence(totals: ManifestTotals, components?: number): string {
  const head =
    components === undefined
      ? plural(totals.files, "file")
      : `${plural(totals.files, "file")} across ${plural(components, "component")}`;
  const kinds: string[] = [];
  if (totals.created > 0) kinds.push(`${totals.created} new`);
  if (totals.changed > 0) kinds.push(`${totals.changed} changed`);
  return `${head}: ${kinds.join(", ")}, +${totals.added} −${totals.removed}.`;
}
