import { GIVES } from "@/lib/build/plain";
import { COMPONENT_NAMES, getComponent, type ComponentName } from "@/lib/components/registry";
import type { TargetConfig } from "@/lib/config/target-config";

export type Include = "yes" | "optional" | "no";

export type Recommendation = {
  component: ComponentName;
  title: string;
  gives: string;
  because: string;
  include: Include;
  built: boolean;
};

const ALWAYS_OPTIONAL: readonly ComponentName[] = ["skills", "model-routing"];

function dependenciesOf(name: ComponentName): ComponentName[] {
  const deps: ComponentName[] = [];
  for (const dep of getComponent(name).dependsOn) {
    const known = COMPONENT_NAMES.find((candidate) => candidate === dep);
    if (known !== undefined) deps.push(known);
  }
  return deps;
}

/**
 * Orders the components so each comes after the ones it depends on.
 *
 * Returns:
 *   Every component name; among the ones ready at the same time, the earlier one in
 *   `COMPONENT_NAMES` comes first.
 *
 * Throws:
 *   Error when the registry's `dependsOn` lists form a cycle.
 */
export function buildOrder(): ComponentName[] {
  const placed: ComponentName[] = [];
  while (placed.length < COMPONENT_NAMES.length) {
    const next = COMPONENT_NAMES.find(
      (name) => !placed.includes(name) && dependenciesOf(name).every((dep) => placed.includes(dep)),
    );
    if (next === undefined) {
      throw new Error("component dependencies form a cycle; fix dependsOn in the registry");
    }
    placed.push(next);
  }
  return placed;
}

function externalIntegrationsInclude(cfg: TargetConfig): Include {
  const hasSlug = cfg.components?.["external-integrations"]?.slug !== undefined;
  return cfg.detected?.originRemote === null && !hasSlug ? "no" : "yes";
}

function includeFor(name: ComponentName, cfg: TargetConfig): Include {
  if (name === "external-integrations") return externalIntegrationsInclude(cfg);
  if (name === "deterministic-tools") {
    return cfg.detected?.tools.semgrep === false ? "optional" : "yes";
  }
  return ALWAYS_OPTIONAL.includes(name) ? "optional" : "yes";
}

function localValidationReason(cfg: TargetConfig): string {
  if (cfg.orchestration.adapter === "no-runtime") {
    return "no compose file, so readiness uses commands";
  }
  return `compose file ${cfg.orchestration.handle["file"] ?? "compose.yml"} runs the app`;
}

function scriptsReason(cfg: TargetConfig): string | null {
  const scripts = Object.keys(cfg.detected?.packageScripts ?? {});
  return scripts.length > 0 ? `package.json has scripts: ${scripts.join(", ")}` : null;
}

function specificReason(name: ComponentName, cfg: TargetConfig, include: Include): string | null {
  if (name === "local-validation") return localValidationReason(cfg);
  if (name === "operational-interfaces") return scriptsReason(cfg);
  if (name === "deterministic-tools" && include === "optional") {
    return "semgrep is not installed; the check reports not established until it is";
  }
  if (name === "external-integrations" && include === "no") {
    return "no git remote, so there is no hosted repo to look up";
  }
  return null;
}

function reasonFor(
  name: ComponentName,
  cfg: TargetConfig,
  includes: ReadonlyMap<ComponentName, Include>,
): string {
  const specific = specificReason(name, cfg, includes.get(name) ?? "yes");
  if (specific !== null) return specific;
  for (const dep of dependenciesOf(name)) {
    if (includes.get(dep) === "yes") {
      return `needs ${getComponent(dep).title}, which is listed above`;
    }
  }
  return "default for every target";
}

/**
 * Recommends which components to build for a target, in build order.
 *
 * Args:
 *   cfg: The target configuration, with `detected` facts when detection ran.
 *   built: Names of components already present in the repo.
 *
 * Returns:
 *   One entry per component with a plain reason for its `include` value.
 */
export function recommend(cfg: TargetConfig, built: ReadonlySet<string>): Recommendation[] {
  const order = buildOrder();
  const includes = new Map<ComponentName, Include>();
  for (const name of order) includes.set(name, includeFor(name, cfg));
  return order.map((name) => ({
    component: name,
    title: getComponent(name).title,
    gives: GIVES[name],
    because: reasonFor(name, cfg, includes),
    include: includes.get(name) ?? "yes",
    built: built.has(name),
  }));
}
