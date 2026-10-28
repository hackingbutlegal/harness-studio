import type { ModelAlias } from "@/lib/agent/types";
import { DEFAULT_BUDGET_USD } from "@/lib/settings-proposal/request";

/** The automated build reasons across the whole repo, so it starts at opus. */
export const AUTO_BUILD_DEFAULT_MODEL: ModelAlias = "opus";

/** Per-component budget: the single-block default on sonnet, twice that above it. */
export function budgetFor(model: ModelAlias): number {
  return model === "sonnet" ? DEFAULT_BUDGET_USD : DEFAULT_BUDGET_USD * 2;
}
