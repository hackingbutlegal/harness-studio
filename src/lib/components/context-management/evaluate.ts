import {
  byteLength,
  classifyFilterRun,
  lineCount,
  probeTools,
  runFilter,
  toolsFor,
  truncate,
  type Classification,
  type FilterRun,
  type StoppedRun,
  type Tool,
  type ToolStatus,
  type Verdict,
} from "@/lib/components/context-management/check";
import type {
  ContextFilter,
  ContextManagementConfig,
} from "@/lib/components/context-management/config";
import { filterFiles, instructionBody, NAME } from "@/lib/components/context-management/generate";
import type { EvalCtx } from "@/lib/components/types";
import { targetRevision } from "@/lib/evidence/git";
import { limitFrom } from "@/lib/evidence/limit";
import type { ComponentState, ResultRecord } from "@/lib/evidence/record";
import { upsertMarkerBlock } from "@/lib/generation/markers";

/** What the check can claim; shared with the not-built record. */
export const LIMIT =
  "each filter was checked against one run of its command at evaluation time; a pass shows " +
  "the filter kept what the predicate tests, not everything the question needs; stderr is " +
  "measured but not filtered";

const SEVERITY: ComponentState[] = ["failed", "blocked", "not-established"];

type FilterOutcome = Classification & {
  name: string;
  observed: string[];
  interpreted: string[];
  openQuestions: string[];
  evidencePaths: string[];
};

async function driftedPaths(ctx: EvalCtx, filter: ContextFilter): Promise<string[]> {
  const drifted: string[] = [];
  for (const file of filterFiles(ctx.cfg.repoPath, filter)) {
    if ((await ctx.readFile(file.path)) !== file.content) {
      drifted.push(file.path);
    }
  }
  return drifted;
}

function driftOutcome(name: string, paths: string[]): FilterOutcome {
  const reason =
    `${paths.join(", ")} differs from what the config generates now; regenerate and apply ` +
    "(the filter was not run)";
  return {
    name,
    state: "failed",
    reason,
    observed: paths.map((path) => `${name}: ${path} differs from what the config generates now`),
    interpreted: [`${name}: failed: ${reason}`],
    openQuestions: [`${name}: who changed the generated files, and should the config change?`],
    evidencePaths: [],
  };
}

/** A filter that could not be checked: a tool was missing or a step of the run stopped. */
function notCheckedOutcome(name: string, stop: Omit<StoppedRun, "stopped">): FilterOutcome {
  return {
    name,
    state: "not-established",
    reason: stop.reason,
    observed: [`${name}: ${stop.observed}`],
    interpreted: [`${name}: not-established: ${stop.reason}`],
    openQuestions: [],
    evidencePaths: stop.evidencePaths,
  };
}

function toolOutcome(name: string, status: ToolStatus): FilterOutcome {
  const reason =
    `${status.tool} is not available, so the filter was not run; install ${status.tool} ` +
    "and evaluate again";
  return notCheckedOutcome(name, { observed: status.detail, reason, evidencePaths: [] });
}

function verdictText(verdict: Verdict): string {
  const detail = verdict.detail === "" ? "" : ` (${verdict.detail})`;
  if (verdict.verdict === "holds") {
    return "holds";
  }
  return verdict.verdict === "fails" ? `does not hold${detail}` : `could not be evaluated${detail}`;
}

function predicateText(filter: ContextFilter): string {
  const { predicate } = filter;
  return predicate.kind === "contains"
    ? `contains ${JSON.stringify(predicate.text)}`
    : `jq -e ${predicate.test}`;
}

function sizeLine(name: string, run: FilterRun): string {
  const raw = run.command.stdout;
  const filtered = run.filterResult.stdout;
  const cut = byteLength(raw) - byteLength(filtered);
  return (
    `${name}: ${run.filterTool} filter exited ${run.filterResult.code}; raw ` +
    `${byteLength(raw)} bytes in ${lineCount(raw)} lines, filtered ${byteLength(filtered)} ` +
    `bytes in ${lineCount(filtered)} lines (${cut > 0 ? `cut ${cut} bytes` : "nothing cut"})`
  );
}

function excerpt(output: string): string {
  return output === "" ? "(empty)" : truncate(output);
}

function runObserved(filter: ContextFilter, run: FilterRun): string[] {
  const { name } = filter;
  const { command, filterResult } = run;
  return [
    `${name}: question: ${filter.question}`,
    `${name}: ran ${filter.command} (exit ${command.code}); stderr ` +
      `${byteLength(command.stderr)} bytes, not filtered`,
    sizeLine(name, run),
    `${name}: predicate ${predicateText(filter)}: on filtered output ` +
      `${verdictText(run.onFiltered)}; on raw output ${verdictText(run.onRaw)}`,
    ...(command.code === 0 ? [] : [`${name}: command stderr: ${truncate(command.stderr)}`]),
    ...(run.filterOk ? [] : [`${name}: filter stderr: ${truncate(filterResult.stderr)}`]),
    `${name}: filtered output: ${excerpt(filterResult.stdout)}`,
  ];
}

function nextAction(filter: ContextFilter, code: number): string {
  return (
    `${filter.name}: Next permitted action: run ${filter.command} by hand from the repo root ` +
    `to see why it exited ${code}; if it needs the target running, start the target and ` +
    "evaluate again. Do not change the filter to hide the failure."
  );
}

function openQuestion(filter: ContextFilter, state: ComponentState, code: number): string {
  const { name, question } = filter;
  if (state === "established") {
    return `${name}: does the predicate capture everything "${question}" needs?`;
  }
  if (state === "failed") {
    return `${name}: what must the filter keep to answer "${question}", and what can it drop?`;
  }
  if (state === "blocked") {
    return `${name}: why did the command exit ${code}: is the target down, or the command wrong?`;
  }
  return `${name}: does the command's stdout carry the answer, or is it on stderr?`;
}

function runOutcome(filter: ContextFilter, run: FilterRun): FilterOutcome {
  const { state, reason } = classifyFilterRun(run);
  const { code } = run.command;
  return {
    name: filter.name,
    state,
    reason,
    observed: runObserved(filter, run),
    interpreted: [
      `${filter.name}: ${state}: ${reason}`,
      ...(state === "blocked" ? [nextAction(filter, code)] : []),
    ],
    openQuestions: [openQuestion(filter, state, code)],
    evidencePaths: [run.rawPath, run.filteredPath],
  };
}

async function checkFilter(
  ctx: EvalCtx,
  filter: ContextFilter,
  tools: Map<Tool, ToolStatus>,
): Promise<FilterOutcome> {
  const drifted = await driftedPaths(ctx, filter);
  if (drifted.length > 0) {
    return driftOutcome(filter.name, drifted);
  }
  const unavailable = toolsFor(filter)
    .map((tool) => tools.get(tool))
    .find((status) => status !== undefined && !status.ok);
  if (unavailable !== undefined) {
    return toolOutcome(filter.name, unavailable);
  }
  const run = await runFilter(ctx, filter);
  return "stopped" in run ? notCheckedOutcome(filter.name, run) : runOutcome(filter, run);
}

/** The instruction block's `drift` (null when it matches), or why it cannot be generated. */
type InstructionCheck = { drift: string | null } | { unbuildable: string };

async function checkInstruction(
  ctx: EvalCtx,
  config: ContextManagementConfig,
): Promise<InstructionCheck> {
  const file = ctx.cfg.agentInstructionFile;
  const content = (await ctx.readFile(file)) ?? "";
  let expected: string;
  try {
    expected = upsertMarkerBlock(content, NAME, instructionBody(config));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      unbuildable:
        `${file}: the ${NAME} block could not be generated for comparison (${message}); ` +
        "nothing was run",
    };
  }
  if (expected === content) {
    return { drift: null };
  }
  return {
    drift:
      `${file}: the ${NAME} block differs from what the config generates now; ` +
      "regenerate and apply",
  };
}

/**
 * Builds the `not-established` record for an evaluation that ran nothing but `git rev-parse`.
 *
 * Args:
 *   ctx: The evaluation context.
 *   gap: Why nothing was run and what to do; also the record's only interpretation.
 *   observed: What was found instead.
 */
export async function notRunRecord(
  ctx: EvalCtx,
  gap: string,
  observed: string[],
): Promise<ResultRecord> {
  return {
    component: NAME,
    state: "not-established",
    observed,
    interpreted: [gap],
    openQuestions: [],
    limit: limitFrom(ctx.cfg, `nothing was run; ${LIMIT}`),
    evidencePaths: [],
    gap,
    ranAt: ctx.now().toISOString(),
    targetRevision: await targetRevision(ctx.cfg.repoPath, ctx.run),
  };
}

function worstState(states: ComponentState[]): ComponentState {
  return SEVERITY.find((state) => states.includes(state)) ?? "established";
}

function gapOf(
  state: ComponentState,
  drift: string | null,
  outcomes: FilterOutcome[],
): string | null {
  if (state === "established") {
    return null;
  }
  if (state === "failed" && drift !== null) {
    return drift;
  }
  const outcome = outcomes.find((o) => o.state === state);
  return outcome === undefined ? null : `${outcome.name}: ${outcome.reason}`;
}

/**
 * Evaluates a built Context Management component.
 *
 * Every generated file is compared with what the config generates now; a filter whose files
 * drifted is `failed` and is not run. The others run live (see `runFilter`).
 *
 * Args:
 *   ctx: The evaluation context.
 *   config: The target's Context Management settings.
 *
 * Returns:
 *   `not-established`, with nothing run, if the config cannot generate the instruction block;
 *   else `failed` if the block drifted or any filter failed, else `blocked` if any filter is
 *   blocked, else `not-established` if any is, else `established`.
 */
export async function evaluateBuilt(
  ctx: EvalCtx,
  config: ContextManagementConfig,
): Promise<ResultRecord> {
  const instruction = await checkInstruction(ctx, config);
  if ("unbuildable" in instruction) {
    return notRunRecord(ctx, instruction.unbuildable, [instruction.unbuildable]);
  }
  const { drift } = instruction;
  const tools = await probeTools(ctx, config.filters.flatMap(toolsFor));
  const outcomes: FilterOutcome[] = [];
  for (const filter of config.filters) {
    outcomes.push(await checkFilter(ctx, filter, tools));
  }
  const states = outcomes.map((o) => o.state);
  const state = worstState(drift === null ? states : [...states, "failed"]);
  const established = states.filter((s) => s === "established").length;
  const toolLines = [...tools.values()].filter((t) => t.ok).map((t) => `${t.tool}: ${t.detail}`);
  return {
    component: NAME,
    state,
    observed: [
      ...toolLines,
      ...(drift === null ? [] : [drift]),
      ...outcomes.flatMap((o) => o.observed),
    ],
    interpreted: [
      `${established} of ${outcomes.length} filters established`,
      ...(drift === null ? [] : ["failed: the instruction block is stale; regenerate and apply"]),
      ...outcomes.flatMap((o) => o.interpreted),
    ],
    openQuestions: outcomes.flatMap((o) => o.openQuestions),
    limit: limitFrom(ctx.cfg, LIMIT),
    evidencePaths: outcomes.flatMap((o) => o.evidencePaths),
    gap: gapOf(state, drift, outcomes),
    ranAt: ctx.now().toISOString(),
    targetRevision: await targetRevision(ctx.cfg.repoPath, ctx.run),
  };
}
