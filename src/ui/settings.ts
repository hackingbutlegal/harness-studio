import type { ComponentsConfig, TargetConfig } from "@/lib/config/target-config";

/** Local Validation's settings are the readiness probes; other components keep theirs here. */
const READINESS_COMPONENT = "local-validation";

type ComponentKey = keyof ComponentsConfig;

/** Returns the settings slice a component's Generate tab edits, or undefined when unset. */
export function settingsOf(config: TargetConfig, name: string): unknown {
  if (name === READINESS_COMPONENT) return config.readiness;
  return config.components?.[name as ComponentKey];
}

/**
 * Returns a copy of `config` with one component's settings replaced; `undefined` removes a
 * component's entry (Local Validation's readiness becomes an empty list).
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

/** Classifies a unified-diff line for display. */
export function diffLineKind(line: string): "add" | "del" | "meta" | "context" {
  if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("@@")) return "meta";
  if (line.startsWith("Index:") || line.startsWith("====")) return "meta";
  if (line.startsWith("+")) return "add";
  if (line.startsWith("-")) return "del";
  return "context";
}

/** Maps an absolute evidence path inside the repo's `.work/` to its repo-relative form. */
export function workPathOf(repoPath: string, absolute: string): string | null {
  const prefix = `${repoPath.replace(/\/+$/, "")}/`;
  if (!absolute.startsWith(prefix)) return null;
  const rel = absolute.slice(prefix.length);
  return rel.startsWith(".work/") ? rel : null;
}

/** Shortens an ISO timestamp to `YYYY-MM-DD HH:MM UTC`; other text is returned unchanged. */
export function shortTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}
