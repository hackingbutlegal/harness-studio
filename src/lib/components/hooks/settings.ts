import { BadRequestError } from "@/lib/api/errors";
import {
  DEFAULT_CONTEXT_FILE,
  DEFAULT_DENY_PATTERNS,
  DEFAULT_HANDOFF_DIR,
  DEFAULT_OBSERVE_LOG,
  DEFAULT_PROBE_COMMAND,
  EXAMPLE_CONFIG,
  type HooksConfig,
} from "@/lib/components/hooks/config";
import type { TargetConfig } from "@/lib/config/target-config";

export const NAME = "hooks";

/** The component's config with defaults applied, one shape per job. */
export type Settings =
  | { job: "control"; denyPatterns: string[]; probeCommand: string }
  | { job: "enrich"; contextFile: string }
  | { job: "observe"; logFile: string }
  | { job: "handoff"; handoffDir: string };

type Entry = HooksConfig;

function controlDefaults(entry: Extract<Entry, { job: "control" }>): Settings {
  return {
    job: "control",
    denyPatterns: entry.denyPatterns ?? [...DEFAULT_DENY_PATTERNS],
    probeCommand: entry.probeCommand ?? DEFAULT_PROBE_COMMAND,
  };
}

function withDefaults(entry: Entry): Settings {
  switch (entry.job) {
    case "control":
      return controlDefaults(entry);
    case "enrich":
      return { job: "enrich", contextFile: entry.contextFile ?? DEFAULT_CONTEXT_FILE };
    case "observe":
      return { job: "observe", logFile: entry.logFile ?? DEFAULT_OBSERVE_LOG };
    case "handoff":
      return { job: "handoff", handoffDir: entry.handoffDir ?? DEFAULT_HANDOFF_DIR };
  }
}

/**
 * Reads the component's settings from the app-owned config.
 *
 * Returns:
 *   The settings with defaults applied, or `undefined` when the config has no entry.
 */
export function readSettings(cfg: TargetConfig): Settings | undefined {
  const entry = cfg.components?.[NAME];
  return entry === undefined ? undefined : withDefaults(entry);
}

/** The message for a config without this component's entry, with an example to copy. */
export function missingConfigMessage(cfg: TargetConfig): string {
  return (
    `${NAME}: target "${cfg.id}" has no components["${NAME}"] config; choose one job ` +
    `(control, enrich, observe or handoff), for example ${JSON.stringify({
      components: { [NAME]: EXAMPLE_CONFIG },
    })}`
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
