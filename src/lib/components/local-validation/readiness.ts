import type { ProbeResult } from "@/lib/adapters/types";
import type { EvalCtx } from "@/lib/components/types";
import type { ComponentState } from "@/lib/evidence/record";

/** The probe kinds that must all run and pass before readiness is established. */
export const REQUIRED_KINDS = ["reach", "tool", "normal-operation"] as const;

/** Runs the target's configured readiness probes through its adapter. */
export async function runReadiness(ctx: EvalCtx): Promise<ProbeResult[]> {
  return ctx.adapter.readiness(ctx.cfg, ctx.run);
}

/**
 * Classifies readiness probe results.
 *
 * An app that answers (reach ok) while the normal-operation probe fails has a dependency
 * down: that is `blocked`, never `established`.
 *
 * Args:
 *   probes: The probe results, in any order.
 *
 * Returns:
 *   `blocked` when at least one reach probe ran, every reach probe passed, and any
 *   normal-operation probe failed;
 *   `established` when the list is non-empty, every probe passed and all three
 *   required kinds are present; otherwise `not-established`.
 */
export function classifyReadiness(probes: ProbeResult[]): ComponentState {
  const reach = probes.filter((p) => p.kind === "reach");
  const reachOk = reach.length > 0 && reach.every((p) => p.ok);
  const normalFailed = probes.some((p) => p.kind === "normal-operation" && !p.ok);
  if (reachOk && normalFailed) {
    return "blocked";
  }
  const allKinds = REQUIRED_KINDS.every((kind) => probes.some((p) => p.kind === kind));
  if (probes.length > 0 && allKinds && probes.every((p) => p.ok)) {
    return "established";
  }
  return "not-established";
}
