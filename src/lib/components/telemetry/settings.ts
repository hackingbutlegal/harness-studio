import { BadRequestError } from "@/lib/api/errors";
import {
  DEFAULT_EVENTS,
  EXAMPLE_CONFIG,
  type Retention,
  type TelemetryConfig,
} from "@/lib/components/telemetry/config";
import type { HookEvent } from "@/lib/generation/hooks-file";
import type { TargetConfig } from "@/lib/config/target-config";

export const NAME = "telemetry";

/** The component's config with defaults applied. */
export type Settings = {
  retention: Retention;
  events: HookEvent[];
  redactPatterns: string[];
};

const EXAMPLE = JSON.stringify({ components: { [NAME]: EXAMPLE_CONFIG } });

/**
 * Reads the component's settings from the app-owned config.
 *
 * Returns:
 *   The settings with defaults applied (the six workshop events, no extra patterns), or
 *   `undefined` when the config has no entry. Events keep their configured order without
 *   duplicates.
 */
export function readSettings(cfg: TargetConfig): Settings | undefined {
  const entry: TelemetryConfig | undefined = cfg.components?.[NAME];
  if (entry === undefined) return undefined;
  return {
    retention: entry.retention,
    events: [...new Set(entry.events ?? DEFAULT_EVENTS)],
    redactPatterns: [...new Set(entry.redactPatterns ?? [])],
  };
}

/** The message for a config without this component's entry, with an example to copy. */
export function missingConfigMessage(cfg: TargetConfig): string {
  return (
    `${NAME}: target "${cfg.id}" has no components["${NAME}"] config; add one with at least ` +
    `the six retention answers, for example ${EXAMPLE}`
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
