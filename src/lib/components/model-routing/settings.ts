import { BadRequestError } from "@/lib/api/errors";
import {
  DEFAULT_PROBES,
  EXAMPLE_CONFIG,
  type ModelRoutingConfig,
} from "@/lib/components/model-routing/config";
import type { TargetConfig } from "@/lib/config/target-config";

export const NAME = "model-routing";

export type Probe = { type: string; prompt: string };

/** The component's config with the probe defaults applied. */
export type Settings = { config: ModelRoutingConfig; probes: { cheap: Probe; expensive: Probe } };

const EXAMPLE = JSON.stringify({ components: { [NAME]: EXAMPLE_CONFIG } });

/**
 * Reads the component's settings from the app-owned config.
 *
 * Returns:
 *   The config with `probes` defaulted to `DEFAULT_PROBES`, or `undefined` when the config
 *   has no entry.
 */
export function readSettings(cfg: TargetConfig): Settings | undefined {
  const config = cfg.components?.[NAME];
  if (config === undefined) return undefined;
  const probes = config.probes ?? DEFAULT_PROBES;
  return { config, probes: { cheap: { ...probes.cheap }, expensive: { ...probes.expensive } } };
}

/** The message for a config without this component's entry, with an example to copy. */
export function missingConfigMessage(cfg: TargetConfig): string {
  return (
    `${NAME}: target "${cfg.id}" has no components["${NAME}"] config; add a default band and ` +
    `the task types to route, for example ${EXAMPLE}`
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
