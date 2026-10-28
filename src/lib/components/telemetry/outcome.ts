import type { EvalCtx } from "@/lib/components/types";
import { targetRevision } from "@/lib/evidence/git";
import { limitFrom } from "@/lib/evidence/limit";
import type { ResultRecord } from "@/lib/evidence/record";
import { NAME } from "@/lib/components/telemetry/settings";

/** A result record before the clock and the revision are stamped on. */
export type Outcome = Omit<ResultRecord, "component" | "ranAt" | "targetRevision">;

export const MAX_OUTPUT_CHARS = 500;

/** Cuts text to the bound used for every observed item. */
export function truncate(text: string): string {
  return text.slice(0, MAX_OUTPUT_CHARS);
}

export const LIMIT =
  "one run of two echo commands under the generated hooks, passed inline by the studio: it " +
  "shows these hooks record those events and that the sample secrets are masked, not that the " +
  "repo's own settings load them in a normal session, that every tool and event is covered, " +
  "or that secrets in other shapes are masked";

/** Stamps the record with the component name, where it was proved, the time and the revision. */
export async function finish(ctx: EvalCtx, outcome: Outcome): Promise<ResultRecord> {
  return {
    component: NAME,
    ...outcome,
    limit: limitFrom(ctx.cfg, outcome.limit),
    ranAt: ctx.now().toISOString(),
    targetRevision: await targetRevision(ctx.cfg.repoPath, ctx.run),
  };
}

/** The check could not observe the condition; `reason` is both the interpretation and the gap. */
export function notEstablished(
  observed: string[],
  reason: string,
  evidencePaths: string[] = [],
): Outcome {
  return {
    state: "not-established",
    observed,
    interpreted: [reason],
    openQuestions: [],
    limit: LIMIT,
    evidencePaths,
    gap: reason,
  };
}
