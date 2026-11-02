import { checkControl } from "@/lib/components/hooks/control";
import { checkEnrich } from "@/lib/components/hooks/enrich";
import { missingParts } from "@/lib/components/hooks/generate";
import { checkHandoff } from "@/lib/components/hooks/handoff";
import { checkObserve } from "@/lib/components/hooks/observe";
import { notEstablished, truncate, type Outcome } from "@/lib/components/hooks/probe";
import { hookScript, scriptPath } from "@/lib/components/hooks/script";
import {
  missingConfigMessage,
  NAME,
  readSettings,
  type Settings,
} from "@/lib/components/hooks/settings";
import type { EvalCtx } from "@/lib/components/types";
import { targetRevision } from "@/lib/evidence/git";
import { limitFrom } from "@/lib/evidence/limit";
import type { ResultRecord } from "@/lib/evidence/record";
import { sha256 } from "@/lib/generation/apply";

const NOT_RUN_LIMIT = "nothing was run; no claim about the hook is made";

function drifted(settings: Settings, onDisk: string, expected: string): Outcome {
  const path = scriptPath(settings.job);
  return {
    state: "failed",
    observed: [
      `${path} on disk (sha256 ${sha256(onDisk)}) differs from what plan generates from the ` +
        `app-owned config now (sha256 ${sha256(expected)})`,
    ],
    interpreted: [
      "the script was edited, or the config changed after it was applied; it was not run",
    ],
    openQuestions: ["was the script edited on purpose? if so, move the change into the config"],
    limit: "only the script's content was compared; no agent session was started",
    evidencePaths: [],
    gap: `${path} drifted from the generated content; regenerate and apply`,
  };
}

async function contextBlocked(ctx: EvalCtx, contextFile: string): Promise<Outcome | string> {
  const content = await ctx.readFile(contextFile);
  if (content !== null) return content;
  const gap = `${contextFile} does not exist; build Memory or create the file, then run again`;
  return {
    state: "blocked",
    observed: [`${contextFile} is missing, so the enrich hook has nothing to load`],
    interpreted: ["the target side lacks the file the hook is meant to deliver"],
    openQuestions: [],
    limit: NOT_RUN_LIMIT,
    evidencePaths: [],
    gap,
  };
}

async function runCheck(ctx: EvalCtx, settings: Settings): Promise<Outcome> {
  switch (settings.job) {
    case "control":
      return checkControl(ctx, settings);
    case "observe":
      return checkObserve(ctx, settings);
    case "enrich":
      return checkEnrich(ctx, settings);
    case "handoff":
      return checkHandoff(ctx, settings);
  }
}

async function preflight(ctx: EvalCtx, settings: Settings): Promise<Outcome | undefined> {
  const parts = await missingParts(ctx);
  if (parts.length > 0) {
    const reason = `not built: ${parts.join("; ")}; generate and apply the plan first`;
    return notEstablished(
      parts.map((part) => `missing: ${truncate(part)}`),
      reason,
      NOT_RUN_LIMIT,
    );
  }
  const expected = hookScript(settings);
  const onDisk = (await ctx.readFile(scriptPath(settings.job))) ?? "";
  if (onDisk !== expected) return drifted(settings, onDisk, expected);
  if (settings.job !== "enrich") return undefined;
  const content = await contextBlocked(ctx, settings.contextFile);
  return typeof content === "string" ? undefined : content;
}

async function decide(ctx: EvalCtx): Promise<Outcome> {
  const settings = readSettings(ctx.cfg);
  if (settings === undefined) {
    const reason = missingConfigMessage(ctx.cfg);
    return notEstablished([`no components["${NAME}"] config`], reason, NOT_RUN_LIMIT);
  }
  const refusal = await preflight(ctx, settings);
  if (refusal !== undefined) return refusal;
  const availability = await ctx.agent.availability();
  if (!availability.available) {
    const why = truncate(availability.reason ?? "no reason was given");
    return notEstablished(
      [`Claude Code is unavailable: ${why}`],
      `Claude Code is unavailable (${why}), so the hook cannot be exercised; install it`,
      NOT_RUN_LIMIT,
    );
  }
  return runCheck(ctx, settings);
}

/**
 * Evaluates the Hooks component. It refuses to run a script that differs from what plan
 * generates, then runs Claude Code with the generated hook and judges the stream and the
 * effect on disk. Never passes by default.
 */
export async function evaluate(ctx: EvalCtx): Promise<ResultRecord> {
  const outcome = await decide(ctx);
  return {
    component: NAME,
    ...outcome,
    limit: limitFrom(ctx.cfg, outcome.limit),
    ranAt: ctx.now().toISOString(),
    targetRevision: await targetRevision(ctx.cfg.repoPath, ctx.run),
  };
}
