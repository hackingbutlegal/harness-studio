import type { AgentRunResult } from "@/lib/agent/types";
import {
  CANARY_EVIDENCE,
  canaryFiles,
  CHECK_SCHEMA,
  checkPrompt,
  judge,
  newNonce,
  parseAnswer,
  readPaths,
  type Verdict,
} from "@/lib/components/memory/check";
import { instructionBody, missingParts } from "@/lib/components/memory/generate";
import {
  memoryPaths,
  missingConfigMessage,
  NAME,
  readSettings,
  SEED_THREAD,
  type Settings,
} from "@/lib/components/memory/settings";
import { parseIndexRows } from "@/lib/components/memory/templates";
import type { EvalCtx } from "@/lib/components/types";
import { harnessRunDirs } from "@/lib/config/studio";
import { targetRevision } from "@/lib/evidence/git";
import { limitFrom } from "@/lib/evidence/limit";
import type { ResultRecord } from "@/lib/evidence/record";
import { upsertMarkerBlock } from "@/lib/generation/markers";

const MAX_OUTPUT_CHARS = 500;
const BUDGET_USD = 0.3;
const TIMEOUT_MS = 120_000;
const CHECK_RECORD = "memory/check.json";
const LIMIT =
  "the check names the index in its prompt and covers one record: it shows the files can be " +
  "followed from index to evidence, not that an agent follows the pointer unprompted in a " +
  "real session, picks the relevant thread, or that the records are true";

type Outcome = Omit<ResultRecord, "component" | "ranAt" | "targetRevision">;
type Discovery = { observed: string[]; problem: string | undefined };

function truncate(text: string): string {
  return text.slice(0, MAX_OUTPUT_CHARS);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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

function stopped(
  state: "not-established" | "failed",
  observed: string[],
  reason: string,
  evidencePaths: string[] = [],
): Outcome {
  return {
    state,
    observed,
    interpreted: [reason],
    openQuestions: [],
    limit: LIMIT,
    evidencePaths,
    gap: reason,
  };
}

/** Discovery: the instruction file carries the unchanged block and the index lists thr-001. */
async function discover(ctx: EvalCtx, settings: Settings): Promise<Discovery> {
  const paths = memoryPaths(settings.threadsDir);
  const instructionFile = ctx.cfg.agentInstructionFile;
  const instruction = (await ctx.readFile(instructionFile)) ?? "";
  const expected = upsertMarkerBlock(instruction, NAME, instructionBody(settings));
  const index = (await ctx.readFile(paths.index)) ?? "";
  const row = parseIndexRows(index).find((r) => r.id === SEED_THREAD);
  const observed = [
    expected === instruction
      ? `${instructionFile}: the ${NAME} marker block equals what plan generates now and ` +
        `names ${paths.index}`
      : `${instructionFile}: the ${NAME} marker block differs from what plan generates now`,
    row === undefined
      ? `${paths.index}: exists but has no row for ${SEED_THREAD}`
      : `${paths.index}: exists and lists ${SEED_THREAD} (${truncate(row.line)})`,
  ];
  if (expected !== instruction) {
    const problem = `${instructionFile} drifted from the generated Memory block; regenerate and apply`;
    return { observed, problem };
  }
  if (row === undefined) {
    const problem = `${paths.index} does not list ${SEED_THREAD}, so discovery leads nowhere; add its row`;
    return { observed, problem };
  }
  return { observed, problem: undefined };
}

type Written = { paths: string[]; failure: string | undefined };

async function writeCanary(ctx: EvalCtx, realIndex: string, nonce: string): Promise<Written> {
  const paths: string[] = [];
  for (const [rel, content] of canaryFiles(realIndex, nonce)) {
    try {
      paths.push(await ctx.writeWorkFile(rel, content));
    } catch (error) {
      const failure = `could not write .work/${rel}: ${truncate(errorText(error))}`;
      return { paths, failure };
    }
  }
  return { paths, failure: undefined };
}

function runLines(result: AgentRunResult, nonce: string): string[] {
  const reads = readPaths(result);
  const answer = parseAnswer(result.structuredOutput);
  const lines = [
    `agent run ${result.outcome}, model ${result.models.join(", ") || "none reported"}, ` +
      `cost ${result.costUsd === null ? "unknown" : `$${result.costUsd}`}`,
    `Read calls: ${reads.length === 0 ? "none" : reads.join(", ")}`,
    `canary value ${nonce} is written only to ${CANARY_EVIDENCE}`,
  ];
  if (answer !== undefined) {
    lines.push(
      `tested: ${truncate(answer.tested)}`,
      `observed: ${truncate(answer.observed)}`,
      `source_path: ${truncate(answer.sourcePath)}`,
    );
  }
  return lines;
}

async function saveCheck(
  ctx: EvalCtx,
  result: AgentRunResult,
  nonce: string,
  verdict: Verdict,
): Promise<{ path?: string; failure?: string }> {
  const record = {
    nonce,
    prompt: checkPrompt(),
    verdict,
    outcome: result.outcome,
    toolCalls: result.toolCalls,
    structuredOutput: result.structuredOutput,
    streamPath: result.streamPath,
  };
  try {
    return { path: await ctx.writeWorkFile(CHECK_RECORD, `${JSON.stringify(record, null, 2)}\n`) };
  } catch (error) {
    return { failure: `could not write .work/${CHECK_RECORD}: ${truncate(errorText(error))}` };
  }
}

function verdictOutcome(verdict: Verdict, observed: string[], paths: string[]): Outcome {
  if (verdict.state !== "established") {
    return stopped(verdict.state, observed, verdict.reason, paths);
  }
  return {
    state: "established",
    observed,
    interpreted: [
      "preservation and discovery held: the block names the index and the index lists the " +
        "seed thread",
      `retrieval held: ${verdict.reason}. The answer came from a file the stream shows it ` +
        "read, since the value exists in no prompt or chat",
    ],
    openQuestions: [
      "does an agent follow the pointer unprompted in a real session? this check names the " +
        "index explicitly",
      "does the agent write a new evidence record after its own test? this check only reads",
    ],
    limit: LIMIT,
    evidencePaths: paths,
    gap: null,
  };
}

async function retrieve(ctx: EvalCtx, settings: Settings, observed: string[]): Promise<Outcome> {
  const realIndex = (await ctx.readFile(memoryPaths(settings.threadsDir).index)) ?? "";
  const nonce = newNonce();
  const written = await writeCanary(ctx, realIndex, nonce);
  if (written.failure !== undefined) {
    return stopped("not-established", [...observed, written.failure], written.failure);
  }
  const { cfg, agent } = ctx;
  const result = await agent.run({
    purpose: "memory-check",
    taskType: "harness-check",
    ...harnessRunDirs(cfg),
    prompt: checkPrompt(),
    model: agent.modelFor("harness-check"),
    maxBudgetUsd: BUDGET_USD,
    tools: ["Read", "Glob", "Grep"],
    permissionMode: "dontAsk",
    restricted: true,
    jsonSchema: CHECK_SCHEMA,
    timeoutMs: TIMEOUT_MS,
  });
  const verdict = judge(result, nonce, BUDGET_USD);
  const lines = [...observed, ...runLines(result, nonce)];
  const saved = await saveCheck(ctx, result, nonce, verdict);
  const paths = [...written.paths];
  if (saved.path !== undefined) paths.push(saved.path);
  if (result.streamPath !== null) paths.push(result.streamPath);
  if (saved.failure !== undefined) {
    return stopped("not-established", [...lines, saved.failure], saved.failure, paths);
  }
  return verdictOutcome(verdict, lines, paths);
}

/**
 * Evaluates Memory live: discovery from the files, then preservation and retrieval through
 * a fresh headless agent.
 *
 * The studio writes a copy of the index plus a canary thread under `.work/memory/`, whose
 * evidence holds a random value, and asks the agent what was observed. It passes only when
 * the stream shows a Read of the evidence file and the answer carries the value.
 *
 * Returns:
 *   `established` when the instruction block and index are as generated and the agent
 *   retrieved the canary; `failed` when the block drifted, the index lacks the seed thread,
 *   or the agent answered without reading or with the wrong value; `not-established` when
 *   the component is not built or configured, Claude Code is unavailable, the run did not
 *   finish (budget, timeout) or returned no structured answer, or a work file was unwritable.
 */
export async function evaluate(ctx: EvalCtx): Promise<ResultRecord> {
  const parts = await missingParts(ctx);
  if (parts.length > 0) {
    const reason = `component not built: ${parts.join(", ")}; run Generate and apply first`;
    return finish(
      ctx,
      stopped(
        "not-established",
        parts.map((p) => `missing: ${p}`),
        reason,
      ),
    );
  }
  const settings = readSettings(ctx.cfg);
  if (settings === undefined) {
    const reason = missingConfigMessage(ctx.cfg);
    return finish(ctx, stopped("not-established", [`no components["${NAME}"] config`], reason));
  }
  const discovery = await discover(ctx, settings);
  if (discovery.problem !== undefined) {
    return finish(ctx, stopped("failed", discovery.observed, discovery.problem));
  }
  const availability = await ctx.agent.availability();
  if (!availability.available) {
    const reason =
      `Claude Code is unavailable (${availability.reason ?? "no reason given"}), so ` +
      "preservation and retrieval were not exercised; install or sign in to Claude Code";
    return finish(ctx, stopped("not-established", discovery.observed, reason));
  }
  return finish(ctx, await retrieve(ctx, settings, discovery.observed));
}
