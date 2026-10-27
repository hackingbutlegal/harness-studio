import { composeAdapter } from "@/lib/adapters/compose-adapter";
import { noRuntimeAdapter } from "@/lib/adapters/no-runtime-adapter";
import { ADAPTER_NAMES, type Adapter, type AdapterName } from "@/lib/adapters/types";

const ADAPTERS: Record<AdapterName, Adapter> = {
  compose: composeAdapter,
  "no-runtime": noRuntimeAdapter,
};

function isAdapterName(name: string): name is AdapterName {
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
