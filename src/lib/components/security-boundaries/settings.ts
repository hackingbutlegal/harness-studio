import { BadRequestError } from "@/lib/api/errors";
import {
  EXAMPLE_CONFIG,
  type SecurityBoundariesConfig,
} from "@/lib/components/security-boundaries/config";
import type { TargetConfig } from "@/lib/config/target-config";

export const NAME = "security-boundaries";

/** The one deny script, its rules data and the tools it covers; all generated. */
export const SCRIPT_PATH = "scripts/hooks/roe-deny.sh";
export const RULES_PATH = "scripts/hooks/roe-rules.json";
export const HOOK_MATCHER = "Bash|Write|Edit|MultiEdit|WebFetch";
export const HOOK_COMMAND = `bash ${SCRIPT_PATH}`;

const EXAMPLE = JSON.stringify({ components: { [NAME]: EXAMPLE_CONFIG } });

/**
 * Reads the component's settings from the app-owned config.
 *
 * Returns:
 *   The settings, or `undefined` when the config has no entry.
 */
export function readSettings(cfg: TargetConfig): SecurityBoundariesConfig | undefined {
  return cfg.components?.[NAME];
}

/** The message for a config without this component's entry, with an example to copy. */
export function missingConfigMessage(cfg: TargetConfig): string {
  return (
    `${NAME}: target "${cfg.id}" has no components["${NAME}"] config; add one naming the ` +
    `library rules, the scope and the stop conditions, for example ${EXAMPLE}`
  );
}

function duplicateRuleId(settings: SecurityBoundariesConfig): string | undefined {
  const seen = new Set<string>(settings.library);
  for (const { id } of settings.custom ?? []) {
    if (seen.has(id)) return id;
    seen.add(id);
  }
  return undefined;
}

/**
 * Reads the component's settings, refusing a config without them.
 *
 * Throws:
 *   BadRequestError naming the target and showing an example config, or when a custom rule
 *   id repeats a library id or another custom id (rule ids name the denial, so they must be
 *   unique).
 */
export function requireSettings(cfg: TargetConfig): SecurityBoundariesConfig {
  const settings = readSettings(cfg);
  if (settings === undefined) throw new BadRequestError(missingConfigMessage(cfg));
  const duplicate = duplicateRuleId(settings);
  if (duplicate !== undefined) {
    throw new BadRequestError(
      `${NAME}: the rule id "${duplicate}" appears twice in the config for target ` +
        `"${cfg.id}"; rename the custom rule`,
    );
  }
  return settings;
}
