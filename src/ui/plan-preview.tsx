"use client";

import { useState } from "react";

import type { FileChange } from "@/lib/generation/diff";
import { changeKind, diffCounts, manifestTotals, totalsSentence } from "@/ui/plan-stats";
import { diffLineKind } from "@/ui/settings";

/** The paths one component contributes to the preview, in the order the plan lists them. */
export interface ManifestGroup {
  key: string;
  /** Shown as an eyebrow over the group; omitted for a single-component preview. */
  title?: string;
  paths: string[];
}

interface ManifestPlan {
  changes: FileChange[];
  diffs: Record<string, string>;
  unchanged: string[];
}

function DiffLines({ path, diff }: { path: string; diff: string }) {
  return (
    <pre className="diff" aria-label={`Changes to ${path}`}>
      {diff.split("\n").map((line, index) => (
        <span key={index} className={`diff__line diff__line--${diffLineKind(line)}`}>
          {line === "" ? " " : line}
        </span>
      ))}
    </pre>
  );
}

/** One file of the manifest: the path, the kind and the line counts; the diff behind a fold. */
function FileRow({
  path,
  kind,
  diff,
  open,
  onToggle,
}: {
  path: string;
  kind: string;
  diff: string;
  open: boolean;
  onToggle: (open: boolean) => void;
}) {
  const counts = diffCounts(diff);
  return (
    <details
      className="manifest__row"
      open={open}
      onToggle={(event) => onToggle(event.currentTarget.open)}
    >
      <summary>
        <span className="manifest__path mono">{path}</span>
        <span className="manifest__kind">{kind}</span>
        <span
          className="manifest__counts mono"
          aria-label={`${counts.added} lines added, ${counts.removed} removed`}
        >
          <span className="manifest__add">+{counts.added}</span>{" "}
          <span className="manifest__del">
            {"−"}
            {counts.removed}
          </span>
        </span>
      </summary>
      {open && <DiffLines path={path} diff={diff} />}
    </details>
  );
}

/**
 * Where each path is listed and how many components touch it. A shared file such as
 * CLAUDE.md appears once, under the first component, with the count beside its kind: its
 * diff is already the combined result, so repeating the row would only lengthen the page.
 */
function placements(
  groups: readonly ManifestGroup[],
): Map<string, { group: string; components: number }> {
  const placed = new Map<string, { group: string; components: number }>();
  for (const group of groups) {
    for (const path of group.paths) {
      const seen = placed.get(path);
      if (seen === undefined) placed.set(path, { group: group.key, components: 1 });
      else seen.components += 1;
    }
  }
  return placed;
}

function kindText(kind: string, components: number): string {
  return components > 1 ? `${kind} · ${components} components` : kind;
}

function ManifestHead({
  sentence,
  openCount,
  total,
  onExpand,
  onCollapse,
}: {
  sentence: string;
  openCount: number;
  total: number;
  onExpand: () => void;
  onCollapse: () => void;
}) {
  return (
    <div className="manifest__head">
      <p className="manifest__summary">{sentence}</p>
      <div className="actions">
        <button
          type="button"
          className="button button--quiet"
          onClick={onExpand}
          disabled={openCount === total}
        >
          Expand all
        </button>
        <button
          type="button"
          className="button button--quiet"
          onClick={onCollapse}
          disabled={openCount === 0}
        >
          Collapse all
        </button>
      </div>
    </div>
  );
}

/**
 * The preview as a manifest: one line per file with its kind and line counts, grouped by
 * component, every diff folded until asked for. The totals read first, the Write action
 * stays within reach, and a long plan takes as many lines as it has files.
 */
export function PlanManifest({
  plan,
  groups,
}: {
  plan: ManifestPlan;
  groups: readonly ManifestGroup[];
}) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const all = Object.keys(plan.diffs);
  const totals = manifestTotals(plan.changes, plan.diffs);
  const placed = placements(groups);
  const toggle = (path: string, next: boolean) =>
    setOpen((prev) => {
      const copy = new Set(prev);
      if (next) copy.add(path);
      else copy.delete(path);
      return copy;
    });
  return (
    <div className="manifest">
      <ManifestHead
        sentence={totalsSentence(totals, groups.length > 1 ? groups.length : undefined)}
        openCount={open.size}
        total={all.length}
        onExpand={() => setOpen(new Set(all))}
        onCollapse={() => setOpen(new Set())}
      />
      {groups.map((group) => (
        <div key={group.key} className="manifest__group">
          {group.title !== undefined && <p className="eyebrow">{group.title}</p>}
          {group.paths
            .filter((path) => placed.get(path)?.group === group.key)
            .map((path) => (
              <FileRow
                key={path}
                path={path}
                kind={kindText(changeKind(plan.changes, path), placed.get(path)?.components ?? 1)}
                diff={plan.diffs[path] ?? ""}
                open={open.has(path)}
                onToggle={(next) => toggle(path, next)}
              />
            ))}
        </div>
      ))}
      {plan.unchanged.length > 0 && <p className="hint">Unchanged: {plan.unchanged.join(", ")}</p>}
    </div>
  );
}
