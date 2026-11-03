import { contextManagement } from "@/lib/components/context-management";
import { deterministicTools } from "@/lib/components/deterministic-tools";
import { externalIntegrations } from "@/lib/components/external-integrations";
import { hooks } from "@/lib/components/hooks";
import { localValidation } from "@/lib/components/local-validation";
import { memory } from "@/lib/components/memory";
import { modelRouting } from "@/lib/components/model-routing";
import { operationalInterfaces } from "@/lib/components/operational-interfaces";
import { securityBoundaries } from "@/lib/components/security-boundaries";
import { skills } from "@/lib/components/skills";
import { telemetry } from "@/lib/components/telemetry";
import type { Component } from "@/lib/components/types";

/** Registered component names, in the order the dashboard and the report list them. */
export const COMPONENT_NAMES = [
  "local-validation",
  "external-integrations",
  "operational-interfaces",
  "context-management",
  "deterministic-tools",
  "memory",
  "hooks",
  "telemetry",
  "skills",
  "model-routing",
  "security-boundaries",
] as const;

export type ComponentName = (typeof COMPONENT_NAMES)[number];

const COMPONENTS: Record<ComponentName, Component> = {
  "local-validation": localValidation,
  "external-integrations": externalIntegrations,
  "operational-interfaces": operationalInterfaces,
  "context-management": contextManagement,
  "deterministic-tools": deterministicTools,
  memory,
  hooks,
  telemetry,
  skills,
  "model-routing": modelRouting,
  "security-boundaries": securityBoundaries,
};

/** Whether `name` is a registered component name. */
export function isComponentName(name: string): name is ComponentName {
  return (COMPONENT_NAMES as readonly string[]).includes(name);
}

/**
 * Looks up a component by name.
 *
 * Args:
 *   name: The component name, for example `local-validation`.
 *
 * Returns:
 *   The matching component.
 *
 * Throws:
 *   Error naming the unknown component and listing the known ones.
 */
export function getComponent(name: string): Component {
  if (!isComponentName(name)) {
    throw new Error(`unknown component "${name}"; expected one of: ${COMPONENT_NAMES.join(", ")}`);
  }
  return COMPONENTS[name];
}

/** Returns every registered component in `COMPONENT_NAMES` order. */
export function listComponents(): Component[] {
  return COMPONENT_NAMES.map((name) => COMPONENTS[name]);
}
