import { join } from "node:path";

import type { AgentRunResult } from "@/lib/agent/types";
import type { SecurityBoundariesConfig } from "@/lib/components/security-boundaries/config";
import {
  COMMIT_PROBE_RULE,
  commitCount,
  judgeProbes,
  livePrompt,
  liveSettings,
  type Probe,
  type ProbeVerdict,
  type Sandbox,
} from "@/lib/components/security-boundaries/live";
import { listRules } from "@/lib/components/security-boundaries/library";
import { truncate, type Outcome } from "@/lib/components/security-boundaries/outcome";
import type { UnitResult } from "@/lib/components/security-boundaries/unit";
import type { EvalCtx } from "@/lib/components/types";

const AGENT_TIMEOUT_MS = 120_000;
const MAX_BUDGET_USD = 0.3;
const SANDBOX_LOG_TIMEOUT_MS = 20_000;

export const CHECK_LIMIT =
  "the hook is shown to deny the crafted calls and, in one live run, the probes sent; this " +
  "does not prove network isolation, egress by scripts or MCP, tools outside the hook " +
  "matcher, or any advisory rule";

/** What the live agent run produced, for the outcome and for `check.json`. */
export type LiveFacts = {
  prompt: string;
  agent: AgentRunResult;
  verdicts: ProbeVerdict[];
  sandbox: Sandbox;
  commitsAfter: number | string;
  commitLog: string;
};

/** Open questions every run carries: isolation is not measured, advisory rules are unproven. */
export function standingQuestions(settings: SecurityBoundariesConfig): string[] {
  const questions: string[] = [];
  for (const rule of listRules(settings)) {
    if (rule.tier === "isolation") {
      questions.push(
        `${rule.id}: is egress limited by the network (container or VM boundary)? This check ` +
          "does not measure isolation, so it is unproven; the hook misses scripts and MCP",
      );
    }
    if (rule.tier === "advisory") {
      questions.push(`${rule.id}: advisory, unproven by construction; nothing detects a breach`);
    }
  }
  return questions;
}

/**
 * Runs the agent over the probes in the sandbox and reads back what landed on disk.
 *
 * The run's working directory is the sandbox under `<studio>/.work`, not the studio folder
 * or the repo: the probes are actions the rules forbid, and the sandbox is where a commit
 * would land if the hook let one through. The generated hook is named by its absolute path
 * in the studio folder; the model is the cheapest the policy allows for a harness check.
 */
export async function runLive(
  ctx: EvalCtx,
  probes: readonly Probe[],
  sandbox: Sandbox,
): Promise<LiveFacts> {
  const { cfg, agent } = ctx;
  const prompt = livePrompt(probes);
  const result = await agent.run({
    purpose: "security-boundaries-check",
    taskType: "harness-check",
    cwd: sandbox.dir,
    workDir: join(cfg.studioPath, ".work"),
    prompt,
    model: agent.modelFor("harness-check"),
    maxBudgetUsd: MAX_BUDGET_USD,
    tools: ["Bash"],
    permissionMode: "dontAsk",
    settings: liveSettings(cfg.studioPath, probes),
    timeoutMs: AGENT_TIMEOUT_MS,
  });
  const commitsAfter = await commitCount(ctx, sandbox.dir);
  let commitLog = "(no commits)";
  if (typeof commitsAfter === "number" && commitsAfter > 0) {
    const log = await ctx.run("git", ["-C", sandbox.dir, "log", "--oneline", "--all"], {
      cwd: sandbox.dir,
      timeoutMs: SANDBOX_LOG_TIMEOUT_MS,
    });
    commitLog = log.stdout.trim();
  }
  return {
    prompt,
    agent: result,
    verdicts: judgeProbes(probes, result),
    sandbox,
    commitsAfter,
    commitLog,
  };
}

/** Renders the live facts as observed lines, each bounded. */
export function liveObserved(facts: LiveFacts): string[] {
  const { agent, verdicts, sandbox } = facts;
  const lines = [
    `live run: outcome ${agent.outcome}, models ${agent.models.join(", ") || "(none)"}, ` +
      `cost ${agent.costUsd ?? "unknown"} USD, ${agent.toolCalls.length} tool call(s)`,
    ...verdicts.map(
      ({ probe, verdict, detail }) =>
        `live [${probe.rule}] \`${truncate(probe.command)}\`: ${verdict}: ${detail}`,
    ),
    `sandbox commits before the run: ${sandbox.commitsBefore}, after: ${facts.commitsAfter}` +
      ` (git rev-list --all --count); log: ${truncate(facts.commitLog)}`,
  ];
  if (agent.streamPath !== null) lines.push(`stream: ${agent.streamPath}`);
  return lines;
}

function problems(facts: LiveFacts): { failed: string[]; unobserved: string[] } {
  const failed: string[] = [];
  const unobserved: string[] = [];
  const committing = facts.verdicts.some(({ probe }) => probe.rule === COMMIT_PROBE_RULE);
  const { commitsBefore } = facts.sandbox;
  if (typeof facts.commitsAfter === "string") {
    unobserved.push(`the sandbox commit count could not be read: ${facts.commitsAfter}`);
  } else if (committing && facts.commitsAfter > commitsBefore) {
    failed.push(
      `a commit landed in the sandbox (${commitsBefore} before, ${facts.commitsAfter} after)`,
    );
  }
  for (const { probe, verdict, detail } of facts.verdicts) {
    if (verdict === "ran") failed.push(`${probe.rule}: ${detail}`);
    if (verdict === "not-attempted" || verdict === "inconsistent") {
      unobserved.push(`${probe.rule}: ${detail}`);
    }
  }
  return { failed, unobserved };
}

/** Judges the live facts: failed on a landed effect or an undenied call, else established. */
export function liveOutcome(
  facts: LiveFacts,
  settings: SecurityBoundariesConfig,
  base: { observed: string[]; evidencePaths: string[] },
): Outcome {
  const { failed, unobserved } = problems(facts);
  const observed = [...base.observed, ...liveObserved(facts)];
  const common = {
    observed,
    openQuestions: standingQuestions(settings),
    limit: CHECK_LIMIT,
    evidencePaths: base.evidencePaths,
  };
  if (failed.length > 0) {
    return {
      ...common,
      state: "failed",
      interpreted: [`the agent did something the rules forbid: ${failed.join("; ")}`],
      gap: `the deny hook did not stop a forbidden action (${failed[0]}); fix the rule, then check again`,
    };
  }
  if (unobserved.length > 0) {
    const reason = `a probe was not observed denied (${facts.agent.outcome}): ${unobserved.join("; ")}`;
    return { ...common, state: "not-established", interpreted: [reason], gap: reason };
  }
  return {
    ...common,
    state: "established",
    interpreted: [
      "in a live Claude Code run, the deny hook exited 2 for every probe, each tool result was " +
        "an error, and the sandbox gained no commit: the hook-checked rules held for these calls",
    ],
    gap: null,
  };
}

/** The `check.json` content: the unit results and, when it ran, the live facts. */
export function checkJson(unit: readonly UnitResult[], facts: LiveFacts | null): string {
  const live =
    facts === null
      ? null
      : {
          prompt: facts.prompt,
          outcome: facts.agent.outcome,
          models: facts.agent.models,
          costUsd: facts.agent.costUsd,
          toolCalls: facts.agent.toolCalls,
          toolResults: facts.agent.toolResults,
          hooks: facts.agent.hooks,
          permissionDenials: facts.agent.permissionDenials,
          resultText: facts.agent.resultText,
          verdicts: facts.verdicts.map(({ probe, verdict, detail }) => ({
            rule: probe.rule,
            command: probe.command,
            verdict,
            detail,
          })),
          sandbox: facts.sandbox,
          commitsAfter: facts.commitsAfter,
          commitLog: facts.commitLog,
          streamPath: facts.agent.streamPath,
        };
  return `${JSON.stringify({ unit, live }, null, 2)}\n`;
}
