import type { BuildComponentView } from "@/lib/build/view";
import type { TargetConfig } from "@/lib/config/target-config";
import { hasSavedSettings, withSettings } from "@/lib/config/component-settings";

/** True when the component has settings to edit and none are saved yet. */
export function needsSettings(row: BuildComponentView): boolean {
  return row.schema !== null && !hasSavedSettings(row.saved ?? undefined);
}

/**
 * Applies every chosen component's proposal to the config where no settings are saved yet.
 *
 * Args:
 *   config: The stored target config.
 *   rows: The Build view's components.
 *   chosen: Component names the user kept checked.
 *
 * Returns:
 *   The config to confirm and the names whose proposal was applied, in row order. A chosen
 *   component with saved settings, or with no proposal, is left as it is.
 */
export function withProposals(
  config: TargetConfig,
  rows: readonly BuildComponentView[],
  chosen: ReadonlySet<string>,
): { config: Record<string, unknown>; applied: string[] } {
  let next: Record<string, unknown> = config;
  const applied: string[] = [];
  for (const row of rows) {
    const name = row.recommendation.component;
    if (!chosen.has(name) || !needsSettings(row) || row.proposal.settings === undefined) continue;
    next = withSettings(next as TargetConfig, name, row.proposal.settings);
    applied.push(name);
  }
  return { config: next, applied };
}
