import { composeAdapter } from "@/lib/adapters/compose-adapter";
import { noRuntimeAdapter } from "@/lib/adapters/no-runtime-adapter";
import type { Adapter } from "@/lib/adapters/types";

export const ADAPTER_NAMES = ["compose", "no-runtime"] as const;

const ADAPTERS: Record<(typeof ADAPTER_NAMES)[number], Adapter> = {
  compose: composeAdapter,
  "no-runtime": noRuntimeAdapter,
};

function isAdapterName(name: string): name is (typeof ADAPTER_NAMES)[number] {
  return (ADAPTER_NAMES as readonly string[]).includes(name);
}

/**
 * Looks up an adapter by its `orchestration.adapter` name.
 *
 * Args:
 *   name: The adapter name from the target configuration.
 *
 * Returns:
 *   The matching adapter.
 *
 * Throws:
 *   Error naming the unknown adapter and listing the known ones.
 */
export function getAdapter(name: string): Adapter {
  if (!isAdapterName(name)) {
    throw new Error(`unknown adapter "${name}"; expected one of: ${ADAPTER_NAMES.join(", ")}`);
  }
  return ADAPTERS[name];
}
