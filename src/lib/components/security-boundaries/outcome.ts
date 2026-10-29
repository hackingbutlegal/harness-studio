import { NAME } from "@/lib/components/security-boundaries/settings";
import type { EvalCtx } from "@/lib/components/types";
import { targetRevision } from "@/lib/evidence/git";
import { limitFrom } from "@/lib/evidence/limit";
import type { ResultRecord } from "@/lib/evidence/record";

export const MAX_OUTPUT_CHARS = 500;
export const NOTHING_RUN = "nothing was run; no claim about the rules of engagement is made";

/** The part of a result record an evaluation step decides; `finish` adds the rest. */
export type Outcome = Omit<ResultRecord, "component" | "ranAt" | "targetRevision">;

/** Cuts untrusted output to the length a result record item may carry. */
export function truncate(text: string): string {
  return text.slice(0, MAX_OUTPUT_CHARS);
}

/** Completes an outcome into the record: component, where it was proved, time and revision. */
export async function finish(ctx: EvalCtx, outcome: Outcome): Promise<ResultRecord> {
  return {
    component: NAME,
    ...outcome,
    limit: limitFrom(ctx.cfg, outcome.limit),
    ranAt: ctx.now().toISOString(),
    targetRevision: await targetRevision(ctx.cfg.repoPath, ctx.run),
  };
}

/** An outcome for a check that could not observe the condition. */
export function notEstablished(
  observed: string[],
  reason: string,
  limit: string,
  evidencePaths: string[] = [],
): Outcome {
  return {
    state: "not-established",
    observed,
    interpreted: [reason],
    openQuestions: [],
    limit,
    evidencePaths,
    gap: reason,
  };
}
