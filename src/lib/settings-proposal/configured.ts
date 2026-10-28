/**
 * A compact summary of the settings already saved for a target, so a later proposal stays
 * consistent with earlier decisions without re-reading the whole config. Capped in size:
 * this goes into every prompt of an automated build.
 */
import { COMPONENT_NAMES } from "@/lib/components/registry";
import { hasSavedSettings, settingsOf } from "@/lib/config/component-settings";
import type { TargetConfig } from "@/lib/config/target-config";

/** Characters of compact JSON kept per component, and for the whole summary. */
export const CONFIGURED_ENTRY_CHARS = 320;
export const CONFIGURED_MAX_CHARS = 1600;

function cut(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 6)} [cut]`;
}

/**
 * One line per component with saved settings, except `exclude`, as `- name: {json}`.
 * Returns undefined when nothing is saved, so the prompt omits the section.
 */
export function configuredSummary(cfg: TargetConfig, exclude?: string): string | undefined {
  const lines: string[] = [];
  for (const name of COMPONENT_NAMES) {
    if (name === exclude) continue;
    const saved = settingsOf(cfg, name);
    if (!hasSavedSettings(saved)) continue;
    lines.push(`- ${name}: ${cut(JSON.stringify(saved), CONFIGURED_ENTRY_CHARS)}`);
  }
  if (lines.length === 0) return undefined;
  return cut(lines.join("\n"), CONFIGURED_MAX_CHARS);
}
