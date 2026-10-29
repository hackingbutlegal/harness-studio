/**
 * Turns `gitnexus query` output into a short, capped text block for the proposal prompt.
 * Only the `query` subcommand is used; its JSON is untrusted output and is rendered as plain
 * lines with line terminators neutralized.
 */
import { z } from "zod";

import type { HandlerDeps } from "@/lib/api/handlers";
import type { TargetConfig } from "@/lib/config/target-config";
import { targetRevision, type RunResult } from "@/lib/evidence/git";
import { gitnexusBin } from "@/lib/settings-proposal/code-graph/bin";
import { cloneDir } from "@/lib/settings-proposal/code-graph/clone";
import { graphStatus, readGraphMeta, shortSha } from "@/lib/settings-proposal/code-graph/status";

/** Upper bound on the whole code graph block, in characters, including the `[cut]` mark. */
export const CODE_GRAPH_MAX_CHARS = 800;

/** Wall-clock bound on one `query` run. */
export const QUERY_TIMEOUT_MS = 15_000;

/** At most this many concepts are queried per prompt. */
export const MAX_CONCEPTS = 2;

const QUERY_LIMIT = "5";
const CUT_MARK = "[cut]";
const LINE_BREAKS = /[\r\n\u2028\u2029]+/g;

export interface CodeGraph {
  available: boolean;
  /** Why no text is available, or a staleness note when text is; null otherwise. */
  reason: string | null;
  text: string;
}

export type QueryIo = Pick<HandlerDeps, "run" | "readRepoFile" | "assertNoSymlinkParts">;

/** gitnexus 1.6 names a flow in `summary`; `name` and `label` cover other versions. */
const processSchema = z.object({
  summary: z.string().optional(),
  name: z.string().optional(),
  label: z.string().optional(),
  step_count: z.number().optional(),
});

const symbolSchema = z.object({
  name: z.string(),
  filePath: z.string().optional(),
  startLine: z.number().optional(),
});

const outputSchema = z.object({
  processes: z.array(z.unknown()).default([]),
  process_symbols: z.array(z.unknown()).default([]),
  definitions: z.array(z.unknown()).default([]),
});

/**
 * The argv after the CLI path for one concept: `query <concept> -r <clone> -l 5 -c <task>`.
 * `clone` is the absolute path of the app's clone under the studio folder, which gitnexus
 * accepts in place of the registry name and which cannot collide with another target's
 * clone. Rendered paths are relative to the clone, so they read as repo paths.
 */
export function queryArgv(concept: string, clone: string, task: string): string[] {
  return ["query", concept, "-r", clone, "-l", QUERY_LIMIT, "-c", task];
}

function oneLine(text: string): string {
  return text.replaceAll(LINE_BREAKS, " ").trim();
}

/** Cuts `text` to `maxChars`, ending a cut text with `[cut]` inside the limit. */
export function cutText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const keep = Math.max(0, maxChars - CUT_MARK.length - 1);
  return `${text.slice(0, keep).trimEnd()}\n${CUT_MARK}`;
}

function processLine(raw: unknown): string | null {
  const parsed = processSchema.safeParse(raw);
  if (!parsed.success) return null;
  const name = parsed.data.summary ?? parsed.data.name ?? parsed.data.label;
  if (name === undefined) return null;
  const steps = parsed.data.step_count === undefined ? "" : ` (${parsed.data.step_count} steps)`;
  return `flow: ${oneLine(name)}${steps}`;
}

function symbolLine(raw: unknown): string | null {
  const parsed = symbolSchema.safeParse(raw);
  if (!parsed.success || parsed.data.filePath === undefined) return null;
  if (parsed.data.startLine === undefined) return null;
  return `${oneLine(parsed.data.name)}  ${oneLine(parsed.data.filePath)}:${parsed.data.startLine}`;
}

/**
 * Renders one query result: one line per flow, then one `name  path:line` per symbol (file
 * entries without a line are skipped, duplicates dropped), cut to `maxChars`.
 *
 * Returns:
 *   The text, empty when the JSON has no usable entries or is not shaped like a result.
 */
export function renderCodeGraph(json: unknown, maxChars: number): string {
  const parsed = outputSchema.safeParse(json);
  if (!parsed.success) return "";
  const lines = new Set<string>();
  for (const raw of parsed.data.processes) {
    const line = processLine(raw);
    if (line !== null) lines.add(line);
  }
  for (const raw of [...parsed.data.process_symbols, ...parsed.data.definitions]) {
    const line = symbolLine(raw);
    if (line !== null) lines.add(line);
  }
  return cutText([...lines].join("\n"), maxChars);
}

/** The line that says what went wrong: an `Error:` line when there is one, else the first. */
function errorLine(text: string): string | undefined {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  return lines.find((line) => /^error\b/i.test(line)) ?? lines[0];
}

function queryFailure(concept: string, result: RunResult): string {
  const detail = errorLine(result.stderr) ?? errorLine(result.stdout);
  const what = `gitnexus query ${JSON.stringify(concept)} exited ${result.code}`;
  return detail === undefined ? what : `${what}: ${detail}`;
}

/** Parses the JSON on stdout; gitnexus prints its banner on stderr, the result on stdout. */
function parseOutput(stdout: string): unknown | undefined {
  try {
    return JSON.parse(stdout) as unknown;
  } catch {
    return undefined;
  }
}

async function queryConcept(
  io: QueryIo,
  cfg: TargetConfig,
  concept: string,
): Promise<{ text: string } | { error: string }> {
  const clone = cloneDir(cfg);
  const argv = [gitnexusBin(), ...queryArgv(concept, clone, cfg.task)];
  const result = await io.run(process.execPath, argv, {
    cwd: clone,
    timeoutMs: QUERY_TIMEOUT_MS,
  });
  if (result.code !== 0) return { error: queryFailure(concept, result) };
  const json = parseOutput(result.stdout);
  if (json === undefined) {
    return { error: `gitnexus query ${JSON.stringify(concept)} printed no JSON` };
  }
  const rendered = renderCodeGraph(json, CODE_GRAPH_MAX_CHARS);
  return { text: rendered === "" ? "" : `${oneLine(concept)}:\n${rendered}` };
}

/**
 * Queries the existing index for up to `MAX_CONCEPTS` concepts and renders the answers into
 * one block of at most `CODE_GRAPH_MAX_CHARS` characters. Never indexes.
 *
 * Returns:
 *   `available: false` with a reason when there are no concepts, no usable index record, a
 *   query fails or prints no JSON, or nothing matched; otherwise the text, with `reason`
 *   noting a stale index when the record does not name HEAD.
 */
export async function codeGraphContext(
  io: QueryIo,
  cfg: TargetConfig,
  concepts: readonly string[],
): Promise<CodeGraph> {
  const none = (reason: string): CodeGraph => ({ available: false, reason, text: "" });
  if (concepts.length === 0) return none("this component has no code graph concepts");
  const index = await indexState(io, cfg);
  if ("unavailable" in index) return none(index.unavailable);
  const sections: string[] = [];
  for (const concept of concepts.slice(0, MAX_CONCEPTS)) {
    const answer = await queryConcept(io, cfg, concept);
    if ("error" in answer) return none(answer.error);
    if (answer.text !== "") sections.push(answer.text);
  }
  const text = cutText(sections.join("\n"), CODE_GRAPH_MAX_CHARS);
  if (text === "") return none("the index has no flows or symbols matching the concepts");
  return { available: true, reason: index.staleNote, text };
}

/** Whether a usable record exists and, if so, whether it lags behind HEAD. */
async function indexState(
  io: QueryIo,
  cfg: TargetConfig,
): Promise<{ unavailable: string } | { staleNote: string | null }> {
  const [head, read] = await Promise.all([
    targetRevision(cfg.repoPath, io.run),
    readGraphMeta(io, cfg),
  ]);
  if (read.meta === null) {
    const reason = read.reason ?? "no code graph index; press Index code graph on the dashboard";
    return { unavailable: reason };
  }
  if (graphStatus(read.meta, head) !== "stale") return { staleNote: null };
  const indexed = shortSha(read.meta.lastCommit);
  return { staleNote: `index is stale: indexed ${indexed}, repo at ${shortSha(head)}` };
}
