import type { ContextFilter } from "@/lib/components/context-management/config";
import { commandArgv } from "@/lib/components/context-management/generate";
import type { EvalCtx } from "@/lib/components/types";
import { GIT_GUARD_ENV, type RunResult } from "@/lib/evidence/git";
import type { ComponentState } from "@/lib/evidence/record";

const COMMAND_TIMEOUT_MS = 60_000;
const TOOL_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_CHARS = 500;
/** `env` exits 127 when it cannot find the program it was asked to run. */
const NOT_FOUND = 127;
/** The runner's message when the process could not be spawned at all. */
const SPAWN_FAILED = /^spawn \S+ E[A-Z]+/;

/** The external programs a filter needs. */
export type Tool = "jq" | "grep";

/** Whether `<tool> --version` ran; `detail` is its first output line or the failure. */
export type ToolStatus = { tool: Tool; ok: boolean; detail: string };

/** A predicate's result on one output; `error` means it could not be evaluated there. */
export type Verdict = { verdict: "holds" | "fails" | "error"; detail: string };

/** Everything one live run of a filter observed. */
export type FilterRun = {
  predicateKind: ContextFilter["predicate"]["kind"];
  command: RunResult;
  rawPath: string;
  filterTool: Tool;
  filterResult: RunResult;
  /** False when the filter program itself failed (grep exit 1, no line matched, is not). */
  filterOk: boolean;
  filteredPath: string;
  onRaw: Verdict;
  onFiltered: Verdict;
};

/** A run that stopped before the filter could be judged: what happened and what it means. */
export type StoppedRun = {
  stopped: true;
  observed: string;
  reason: string;
  /** The work files saved before the run stopped. */
  evidencePaths: string[];
};

/** The state one filter earned and why. */
export type Classification = { state: ComponentState; reason: string };

/** Thrown inside one filter run when a step could not happen; `runFilter` records it. */
class StopRun extends Error {
  readonly observed: string;

  constructor(observed: string, reason: string) {
    super(reason);
    this.observed = observed;
  }
}

/** Cuts process output to the length a record carries. */
export function truncate(output: string): string {
  return output.slice(0, MAX_OUTPUT_CHARS);
}

/** UTF-8 size of `text` in bytes. */
export function byteLength(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

/** Number of lines in `text`, counting a final line without a newline. */
export function lineCount(text: string): number {
  if (text === "") {
    return 0;
  }
  const breaks = text.split("\n").length - 1;
  return text.endsWith("\n") ? breaks : breaks + 1;
}

/** The tools a filter needs: its filter program, plus jq for a jq predicate. */
export function toolsFor(filter: ContextFilter): Tool[] {
  const tools: Tool[] = [filter.filter.kind];
  if (filter.predicate.kind === "jq" && !tools.includes("jq")) {
    tools.push("jq");
  }
  return tools;
}

async function probeTool(ctx: EvalCtx, tool: Tool): Promise<ToolStatus> {
  const opts = { cwd: ctx.cfg.repoPath, timeoutMs: TOOL_TIMEOUT_MS };
  const result = await ctx.run(tool, ["--version"], opts);
  if (result.code === 0) {
    const [first = ""] = result.stdout.trim().split("\n");
    return { tool, ok: true, detail: truncate(first === "" ? "(no version output)" : first) };
  }
  const output = `${result.stdout}${result.stderr}`.trim();
  return {
    tool,
    ok: false,
    detail: `${tool} --version exited ${result.code}: ${truncate(output)}`,
  };
}

/**
 * Runs `<tool> --version` once for each tool the filters need, in order.
 *
 * Returns:
 *   The status of every tool in `tools`; a tool that is not installed is `ok: false`.
 */
export async function probeTools(ctx: EvalCtx, tools: Tool[]): Promise<Map<Tool, ToolStatus>> {
  const statuses = new Map<Tool, ToolStatus>();
  for (const tool of tools) {
    if (!statuses.has(tool)) {
      statuses.set(tool, await probeTool(ctx, tool));
    }
  }
  return statuses;
}

/**
 * Runs argv in the repo under `env` with `core.fsmonitor` forced off, so a git the program
 * runs there never starts a monitor program named in the repo's `.git/config`.
 *
 * Throws:
 *   StopRun when the program did not start (not found, or not spawned): nothing was observed.
 */
async function runGuarded(ctx: EvalCtx, argv: string[], timeoutMs: number): Promise<RunResult> {
  const env = [...GIT_GUARD_ENV, ...argv];
  const result = await ctx.run("env", env, { cwd: ctx.cfg.repoPath, timeoutMs });
  if (result.code === NOT_FOUND || SPAWN_FAILED.test(result.stderr)) {
    const [program = ""] = argv;
    throw new StopRun(
      `${program} did not start (exit ${result.code}): ${truncate(result.stderr.trim())}`,
      `${program} could not be started, so the filter could not be checked; install it or put ` +
        "it on PATH, then evaluate again",
    );
  }
  return result;
}

function filterArgv(filter: ContextFilter, rawPath: string): [Tool, string[]] {
  if (filter.filter.kind === "jq") {
    return ["jq", ["-c", filter.filter.expr, rawPath]];
  }
  return ["grep", ["-E", "-e", filter.filter.pattern, rawPath]];
}

const HOLDS: Verdict = { verdict: "holds", detail: "" };

async function judge(
  ctx: EvalCtx,
  filter: ContextFilter,
  content: string,
  path: string,
): Promise<Verdict> {
  const { predicate } = filter;
  if (predicate.kind === "contains") {
    return content.includes(predicate.text) ? HOLDS : { verdict: "fails", detail: "" };
  }
  const result = await runGuarded(ctx, ["jq", "-e", predicate.test, path], TOOL_TIMEOUT_MS);
  if (result.code === 0) {
    return HOLDS;
  }
  if (result.code === 1 || result.code === 4) {
    const why = result.code === 1 ? "last output was false or null" : "no output";
    return { verdict: "fails", detail: `jq -e exited ${result.code}: ${why}` };
  }
  return {
    verdict: "error",
    detail: `jq -e exited ${result.code}: ${truncate(result.stderr.trim())}`,
  };
}

/**
 * Writes `.work/<rel>` and adds its path to `saved`.
 *
 * Throws:
 *   StopRun naming the path and the error when the write fails.
 */
async function save(ctx: EvalCtx, rel: string, content: string, saved: string[]): Promise<string> {
  let path: string;
  try {
    path = await ctx.writeWorkFile(rel, content);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new StopRun(
      `writing .work/${rel} failed: ${message}`,
      `.work/${rel} could not be written (${message}), so the filter could not be checked; ` +
        "fix .work/ and evaluate again",
    );
  }
  saved.push(path);
  return path;
}

async function observe(ctx: EvalCtx, filter: ContextFilter, saved: string[]): Promise<FilterRun> {
  const command = await runGuarded(ctx, commandArgv(filter), COMMAND_TIMEOUT_MS);
  const rawPath = await save(ctx, `context/${filter.name}.raw.txt`, command.stdout, saved);
  const [filterTool, filterArgs] = filterArgv(filter, rawPath);
  const filterResult = await runGuarded(ctx, [filterTool, ...filterArgs], TOOL_TIMEOUT_MS);
  const filtered = filterResult.stdout;
  const filteredRel = `context/${filter.name}.filtered.txt`;
  const filteredPath = await save(ctx, filteredRel, filtered, saved);
  const noLineMatched = filterTool === "grep" && filterResult.code === 1;
  return {
    predicateKind: filter.predicate.kind,
    command,
    rawPath,
    filterTool,
    filterResult,
    filterOk: filterResult.code === 0 || noLineMatched,
    filteredPath,
    onRaw: await judge(ctx, filter, command.stdout, rawPath),
    onFiltered: await judge(ctx, filter, filtered, filteredPath),
  };
}

/**
 * Runs one filter live: the noisy command as argv, then the filter and the predicate over
 * the saved output, each under `env` with `core.fsmonitor` off. Never runs a repo file; the
 * filter comes from the app-owned config.
 *
 * Args:
 *   ctx: The evaluation context. Raw and filtered output go to `.work/context/<name>.*.txt`.
 *   filter: The configured filter.
 *
 * Returns:
 *   What the run observed, including the predicate on both the raw and filtered output; or,
 *   when a program did not start or a work file could not be written, a `StoppedRun` saying
 *   which, since the filter could not be judged.
 */
export async function runFilter(
  ctx: EvalCtx,
  filter: ContextFilter,
): Promise<FilterRun | StoppedRun> {
  const saved: string[] = [];
  try {
    return await observe(ctx, filter, saved);
  } catch (error) {
    if (!(error instanceof StopRun)) {
      throw error;
    }
    return { stopped: true, observed: error.observed, reason: error.message, evidencePaths: saved };
  }
}

function lostAnswer(run: FilterRun): string {
  if (!run.filterOk) {
    const stderr = truncate(run.filterResult.stderr.trim());
    return (
      "the raw output satisfies the predicate but the filter failed on it " +
      `(${run.filterTool} exited ${run.filterResult.code}: ${stderr})`
    );
  }
  if (run.onFiltered.verdict === "error") {
    return (
      "the raw output satisfies the predicate but it could not be evaluated on the filtered " +
      `output (${run.onFiltered.detail})`
    );
  }
  return (
    "the raw output satisfies the predicate and the filtered output does not: " +
    "the filter cut the answer"
  );
}

function unanswered(run: FilterRun): Classification {
  if (run.command.code !== 0) {
    const stderr = truncate(run.command.stderr.trim());
    return {
      state: "blocked",
      reason: `the command exited ${run.command.code} without the answer in its output: ${stderr}`,
    };
  }
  if (run.onRaw.verdict === "fails" && run.predicateKind === "contains") {
    return {
      state: "not-established",
      reason:
        "the raw output does not contain the text either: the command never contained the answer",
    };
  }
  if (run.onRaw.verdict === "fails") {
    return {
      state: "not-established",
      reason:
        "the jq test does not hold on the raw output either; a test written for the filtered " +
        "shape may not apply to the raw output, so where the answer went is unknown",
    };
  }
  return {
    state: "not-established",
    reason:
      `the predicate could not be evaluated on the raw output (${run.onRaw.detail}), so ` +
      "whether the filter cut the answer is unknown",
  };
}

/**
 * Classifies one filter run.
 *
 * Returns:
 *   `established` when the filter ran, its output satisfies the predicate and is smaller
 *   than the raw output; `failed` when that output is not smaller, or the raw output
 *   satisfies the predicate and the filtered output does not; `blocked` when the command
 *   exited non-zero and neither output holds the answer; otherwise `not-established`.
 *   Only a `contains` predicate failing on the raw output shows the command lacked the
 *   answer; a jq test may be written for the filtered shape and not apply to the raw one.
 *   A non-zero exit whose output holds the answer (a test run that reports failures) is
 *   judged on the filter alone.
 */
export function classifyFilterRun(run: FilterRun): Classification {
  const rawBytes = byteLength(run.command.stdout);
  const filteredBytes = byteLength(run.filterResult.stdout);
  if (run.filterOk && run.onFiltered.verdict === "holds") {
    if (filteredBytes < rawBytes) {
      return {
        state: "established",
        reason: `the filtered output keeps the answer in ${filteredBytes} of ${rawBytes} bytes`,
      };
    }
    return {
      state: "failed",
      reason:
        `the filtered output (${filteredBytes} bytes) is not smaller than the raw output ` +
        `(${rawBytes} bytes)`,
    };
  }
  if (run.onRaw.verdict === "holds") {
    return { state: "failed", reason: lostAnswer(run) };
  }
  return unanswered(run);
}
