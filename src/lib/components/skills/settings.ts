import { BadRequestError } from "@/lib/api/errors";
import {
  DEFAULT_MAX_COST_USD,
  DEFAULT_SKILL_NAME,
  EXAMPLE_CONFIG,
} from "@/lib/components/skills/config";
import type { TargetConfig } from "@/lib/config/target-config";

export const NAME = "skills";

/** The component's config with defaults applied; `description` stays unset for the default. */
export type Settings = {
  name: string;
  description: string | undefined;
  shouldTrigger: string;
  shouldNotTrigger: string;
  maxCostUsd: number;
  runs: number;
};

const EXAMPLE = JSON.stringify({ components: { [NAME]: EXAMPLE_CONFIG } });

/**
 * Reads the component's settings from the app-owned config.
 *
 * Returns:
 *   The settings with defaults applied, or `undefined` when the config has no entry.
 */
export function readSettings(cfg: TargetConfig): Settings | undefined {
  const entry = cfg.components?.[NAME];
  if (entry === undefined) return undefined;
  return {
    name: entry.name ?? DEFAULT_SKILL_NAME,
    description: entry.description,
    shouldTrigger: entry.shouldTrigger,
    shouldNotTrigger: entry.shouldNotTrigger,
    maxCostUsd: entry.maxCostUsd ?? DEFAULT_MAX_COST_USD,
    runs: entry.runs ?? 1,
  };
}

/** The message for a config without this component's entry, with an example to copy. */
export function missingConfigMessage(cfg: TargetConfig): string {
  return (
    `${NAME}: target "${cfg.id}" has no components["${NAME}"] config; add one with a request ` +
    `the skill must trigger on and an unrelated one it must not, for example ${EXAMPLE}`
  );
}

/**
 * Reads the component's settings, refusing a config without them.
 *
 * Throws:
 *   BadRequestError naming the target and showing an example config.
 */
export function requireSettings(cfg: TargetConfig): Settings {
  const settings = readSettings(cfg);
  if (settings === undefined) throw new BadRequestError(missingConfigMessage(cfg));
  return settings;
}
