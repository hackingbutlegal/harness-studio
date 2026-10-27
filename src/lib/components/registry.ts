import { localValidation } from "@/lib/components/local-validation";
import type { Component } from "@/lib/components/types";

export const COMPONENT_NAMES = ["local-validation"] as const;

const COMPONENTS: Record<(typeof COMPONENT_NAMES)[number], Component> = {
  "local-validation": localValidation,
};

function isComponentName(name: string): name is (typeof COMPONENT_NAMES)[number] {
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
