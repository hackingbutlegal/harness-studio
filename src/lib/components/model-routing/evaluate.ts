import { bandFor, modelRank, PolicyRefusal, type ModelBand } from "@/lib/agent/policy";
import { LEDGER_FILE, type AgentRunResult, type ModelAlias } from "@/lib/agent/types";
import {
  classifyModels,
  readRunSummaries,
  type Classification,
  type LedgerRunSummary,
} from "@/lib/components/model-routing/ledger";
import { missingParts, policyJson, POLICY_PATH } from "@/lib/components/model-routing/generate";
import {
  missingConfigMessage,
  NAME,
  readSettings,
  type Probe,
  type Settings,
} from "@/lib/components/model-routing/settings";
import type { EvalCtx } from "@/lib/components/types";
import { harnessRunDirs } from "@/lib/config/studio";
import { targetRevision } from "@/lib/evidence/git";
import { limitFrom } from "@/lib/evidence/limit";
import type { ResultRecord } from "@/lib/evidence/record";
import { sha256 } from "@/lib/generation/apply";

const MAX_OUTPUT_CHARS = 500;
const PROBE_BUDGET_USD = 0.1;
const PROBE_TIMEOUT_MS = 120_000;
const LEDGER_PATH = `.work/${LEDGER_FILE}`;
const CHECK_FILE = "model-routing/check.json";
const NOTHING_RUN = "no governed run was made; no claim about model routing is made";
const LIMIT =
  "two one-turn governed runs: they show which models the ledger recorded for these two task " +
  "types now, not what an interactive session or any other run used";

type Outcome = Omit<ResultRecord, "component" | "ranAt" | "targetRevision">;
type Kind = "cheap" | "expensive";
type Probed = {
  kind: Kind;
  probe: Probe;
  band: ModelBand;
  model: ModelAlias;
  result: AgentRunResult;
  record: LedgerRunSummary | undefined;
};
type Verdict = Pick<Outcome, "state" | "interpreted" | "openQuestions" | "gap">;

function truncate(text: string): string {
  return text.slice(0, MAX_OUTPUT_CHARS);
}

async function finish(ctx: EvalCtx, outcome: Outcome): Promise<ResultRecord> {
  return {
    component: NAME,
    ...outcome,
    limit: limitFrom(ctx.cfg, outcome.limit),
    ranAt: ctx.now().toISOString(),
    targetRevision: await targetRevision(ctx.cfg.repoPath, ctx.run),
  };
}

function notEstablished(observed: string[], reason: string, limit = LIMIT): Outcome {
  return {
    state: "not-established",
    observed,
    interpreted: [reason],
    openQuestions: [],
    limit,
    evidencePaths: [],
    gap: reason,
  };
}

function drifted(onDisk: string, expected: string): Outcome {
  return {
    state: "failed",
    observed: [
      `${POLICY_PATH} on disk (sha256 ${sha256(onDisk)}) differs from what plan generates from ` +
        `the app-owned config now (sha256 ${sha256(expected)})`,
    ],
    interpreted: [
      "the policy mirror was edited, or the config changed after it was applied; no run was made",
    ],
    openQuestions: ["was the mirror edited on purpose? the app enforces its own copy regardless"],
    limit: "only the mirror's content was compared; no run was made",
    evidencePaths: [],
    gap: `${POLICY_PATH} drifted from the generated content; regenerate and apply`,
  };
}

async function runProbe(ctx: EvalCtx, kind: Kind, probe: Probe): Promise<Omit<Probed, "record">> {
  const model = ctx.agent.modelFor(probe.type);
  const result = await ctx.agent.run({
    purpose: `model-routing-${kind}`,
    taskType: probe.type,
    ...harnessRunDirs(ctx.cfg),
    prompt: probe.prompt,
    model,
    maxBudgetUsd: PROBE_BUDGET_USD,
    tools: [],
    permissionMode: "dontAsk",
    timeoutMs: PROBE_TIMEOUT_MS,
  });
  return { kind, probe, band: bandFor(ctx.agent.policy, probe.type), model, result };
}

function bandText(band: ModelBand): string {
  return `${band.floor}..${band.ceiling}`;
}

function describeProbe(p: Probed): string {
  const { result, record } = p;
  const models = record === undefined ? "no ledger line" : `[${record.models.join(", ")}]`;
  return truncate(
    `${p.kind} probe: task type ${p.probe.type}, band ${bandText(p.band)}, picked ${p.model}; ` +
      `run ${result.runId} ended ${result.outcome}, cost ${result.costUsd ?? "unknown"} USD; ` +
      `ledger models ${models}`,
  );
}

function classify(p: Probed): Classification | undefined {
  return p.record === undefined ? undefined : classifyModels(p.record.models, p.band);
}

function failedVerdict(p: Probed, cls: Extract<Classification, { kind: "outside" }>): Verdict {
  const gap =
    `the ledger records ${cls.model} for the ${p.kind} probe (task type ${p.probe.type}), ` +
    `outside its band ${bandText(p.band)}; find what chose that model`;
  return {
    state: "failed",
    interpreted: [
      gap,
      `the app picked ${p.model} for this run, so the run did not follow the pick`,
    ],
    openQuestions: ["did a setting, an environment variable or a subagent override the model?"],
    gap,
  };
}

function unmet(p: Probed, cls: Classification | undefined): string | undefined {
  if (p.result.outcome !== "success") {
    return `the ${p.kind} probe ended ${p.result.outcome}, so no model was observed for it`;
  }
  if (cls === undefined) {
    return (
      `no RunSummary line for run ${p.result.runId} in ${LEDGER_PATH}; the ledger is where ` +
      `this component's evidence lives and ${NAME} depends on telemetry, so build Telemetry ` +
      "and make sure the path is writable"
    );
  }
  if (cls.kind === "unknown") {
    return `the ledger names model ${cls.model} for the ${p.kind} probe, which maps to no alias`;
  }
  if (cls.kind === "empty") return `the ledger names no model for the ${p.kind} probe`;
  return undefined;
}

function stalled(reason: string): Verdict {
  return { state: "not-established", interpreted: [reason], openQuestions: [], gap: reason };
}

function orderVerdict(cheap: ModelAlias, expensive: ModelAlias): Verdict {
  if (modelRank(cheap) > modelRank(expensive)) {
    return stalled(
      `the cheap probe used ${cheap}, more capable than ${expensive} used by the expensive ` +
        "probe; the bands do not separate the two tasks, so set a lower band for the cheap type",
    );
  }
  const overlap =
    cheap === expensive
      ? [
          `both probes ran on ${cheap} because their bands overlap; band conformance is shown, ` +
            "separation between the two tasks is not",
        ]
      : [];
  return {
    state: "established",
    interpreted: [
      `the ledger records ${cheap} for the cheap probe and ${expensive} for the expensive ` +
        "probe, each within its band, and the cheap model ranks no higher",
      ...overlap,
    ],
    openQuestions: ["does the same band hold in the researcher's interactive sessions?"],
    gap: null,
  };
}

type Pair = { probe: Probed; cls: Classification | undefined };

function firstProblem(pairs: Pair[]): Verdict | undefined {
  for (const { probe, cls } of pairs) {
    if (cls?.kind === "outside") return failedVerdict(probe, cls);
  }
  for (const { probe, cls } of pairs) {
    const reason = unmet(probe, cls);
    if (reason !== undefined) return stalled(reason);
  }
  return undefined;
}

function judge(cheap: Probed, expensive: Probed): Verdict {
  const pairs = [cheap, expensive].map((probe) => ({ probe, cls: classify(probe) }));
  const problem = firstProblem(pairs);
  if (problem !== undefined) return problem;
  const [cheapCls, expensiveCls] = pairs.map((pair) => pair.cls);
  if (cheapCls?.kind !== "within" || expensiveCls?.kind !== "within") {
    return stalled("the ledger records could not be compared");
  }
  return orderVerdict(cheapCls.top, expensiveCls.top);
}

function evidenceJson(probed: Probed[], verdict: Verdict): string {
  const entry = (p: Probed): Record<string, unknown> => ({
    kind: p.kind,
    request: { task_type: p.probe.type, band: p.band, picked_model: p.model },
    run_id: p.result.runId,
    outcome: p.result.outcome,
    cost_usd: p.result.costUsd,
    stream_path: p.result.streamPath,
    ledger_record: p.record ?? null,
  });
  const total = probed.reduce((sum, p) => sum + (p.result.costUsd ?? 0), 0);
  const check = {
    state: verdict.state,
    gap: verdict.gap,
    runs: probed.map(entry),
    cost_usd: total,
  };
  return `${JSON.stringify(check, null, 2)}\n`;
}

function attachRecords(probed: Omit<Probed, "record">[], ledger: string | null): Probed[] {
  const summaries = ledger === null ? [] : readRunSummaries(ledger);
  return probed.map((p) => ({
    ...p,
    record: summaries.find((line) => line.run_id === p.result.runId),
  }));
}

async function runBoth(ctx: EvalCtx, settings: Settings): Promise<Omit<Probed, "record">[]> {
  const cheap = await runProbe(ctx, "cheap", settings.probes.cheap);
  const expensive = await runProbe(ctx, "expensive", settings.probes.expensive);
  return [cheap, expensive];
}

function refused(error: PolicyRefusal): Outcome {
  const message = truncate(error.message);
  return {
    state: "failed",
    observed: [`the governed host refused its own pick: ${message}`],
    interpreted: ["the policy is inconsistent: the app's own pick must lie inside its band"],
    openQuestions: [],
    limit: LIMIT,
    evidencePaths: [],
    gap: `fix the policy so every probe's floor lies inside its band: ${message}`,
  };
}

async function judged(ctx: EvalCtx, runs: Omit<Probed, "record">[]): Promise<Outcome> {
  const probed = attachRecords(runs, await ctx.readFile(LEDGER_PATH));
  const [cheap, expensive] = probed;
  if (cheap === undefined || expensive === undefined) throw new Error("expected two probe runs");
  const verdict = judge(cheap, expensive);
  const observed = probed.map(describeProbe);
  try {
    const path = await ctx.writeWorkFile(CHECK_FILE, evidenceJson(probed, verdict));
    const streams = probed.flatMap((p) =>
      p.result.streamPath === null ? [] : [p.result.streamPath],
    );
    return { ...verdict, observed, limit: LIMIT, evidencePaths: [path, ...streams] };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const failure = `could not write .work/${CHECK_FILE}: ${truncate(message)}`;
    return notEstablished([...observed, failure], `${failure}; fix that path and evaluate again`);
  }
}

async function evaluateConfigured(ctx: EvalCtx, settings: Settings): Promise<Outcome> {
  const onDisk = await ctx.readFile(POLICY_PATH);
  const expected = policyJson(ctx.cfg);
  if (onDisk !== expected) return drifted(onDisk ?? "", expected);
  const availability = await ctx.agent.availability();
  if (!availability.available) {
    const reason = `Claude Code is unavailable: ${availability.reason ?? "no reason given"}`;
    return notEstablished([reason], `${reason}; install or fix it and evaluate again`, NOTHING_RUN);
  }
  try {
    return await judged(ctx, await runBoth(ctx, settings));
  } catch (error) {
    if (error instanceof PolicyRefusal) return refused(error);
    throw error;
  }
}

/**
 * Evaluates Model Routing live with two governed one-turn runs, then reads the ledger.
 *
 * Returns:
 *   `established` when the ledger records each run's model inside its band and the cheap
 *   probe's model ranks no higher than the expensive probe's; `failed` when a recorded
 *   model is outside its band, the mirror drifted, or the host refused its own pick;
 *   `not-established` when the component is not built or configured, Claude Code is
 *   unavailable, a run did not succeed, or a ledger line is missing or unreadable.
 */
export async function evaluate(ctx: EvalCtx): Promise<ResultRecord> {
  const parts = await missingParts(ctx);
  if (parts.length > 0) {
    const message = `component not built: ${parts.join(", ")}; run Generate and apply first`;
    const observed = parts.map((part) => `missing: ${part}`);
    return finish(ctx, notEstablished(observed, message, NOTHING_RUN));
  }
  const settings = readSettings(ctx.cfg);
  if (settings === undefined) {
    const observed = [`no components["${NAME}"] config`];
    return finish(ctx, notEstablished(observed, missingConfigMessage(ctx.cfg), NOTHING_RUN));
  }
  return finish(ctx, await evaluateConfigured(ctx, settings));
}
