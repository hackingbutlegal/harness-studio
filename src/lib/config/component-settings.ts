/**
 * Where a component's settings live in the target config and how to replace them. Local
 * Validation's settings are the readiness probes; every other component keeps its entry
 * under `components`.
 */
import type { ComponentsConfig, TargetConfig } from "@/lib/config/target-config";

const READINESS_COMPONENT = "local-validation";

type ComponentKey = keyof ComponentsConfig;

/** Returns the settings slice a component edits, or undefined when unset. */
export function settingsOf(config: TargetConfig, name: string): unknown {
  if (name === READINESS_COMPONENT) return config.readiness;
  return config.components?.[name as ComponentKey];
}

/** True when a component has settings saved; an empty readiness list counts as none. */
export function hasSavedSettings(saved: unknown): boolean {
  return !(saved === undefined || (Array.isArray(saved) && saved.length === 0));
}

/**
 * Returns a copy of `config` with one component's settings replaced; `undefined` removes a
 * component's entry (Local Validation's readiness becomes an empty list). The result is a
 * plain object because the caller validates it with the config schema before storing it.
 */
export function withSettings(
  config: TargetConfig,
  name: string,
  value: unknown,
): Record<string, unknown> {
  if (name === READINESS_COMPONENT) return { ...config, readiness: value ?? [] };
  const components: Record<string, unknown> = { ...config.components };
  if (value === undefined) delete components[name];
  else components[name] = value;
  const { components: _old, ...rest } = config;
  return Object.keys(components).length === 0 ? rest : { ...rest, components };
}
