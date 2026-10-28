import type { AgentRunResult } from "@/lib/agent/types";

/** One parsed ledger line. */
export type LedgerLine = Record<string, unknown>;

/** Counts the complete lines in ledger text; a blank line is not a line. */
export function countLines(text: string | null): number {
  return text === null ? 0 : text.split("\n").filter((line) => line.trim() !== "").length;
}

function parseObject(line: string): LedgerLine | undefined {
  try {
    const parsed: unknown = JSON.parse(line);
    const isObject = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed);
    return isObject ? (parsed as LedgerLine) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Parses the lines after the first `skip` lines.
 *
 * Returns:
 *   The objects found, and how many lines were not JSON objects (a hook that wrote junk).
 */
export function parseNewLines(
  text: string | null,
  skip: number,
): { lines: LedgerLine[]; raw: string[]; malformed: number } {
  const raw = (text ?? "")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .slice(skip);
  const lines: LedgerLine[] = [];
  let malformed = 0;
  for (const line of raw) {
    const parsed = parseObject(line);
    if (parsed === undefined) malformed += 1;
    else lines.push(parsed);
  }
  return { lines, raw, malformed };
}

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function toolIdOf(line: LedgerLine): string | undefined {
  return text(line["tool_use_id"]);
}

/** What the new ledger lines say about one run, compared with what the stream reported. */
export type Coverage = {
  toolUseIds: string[];
  preCount: number;
  postCount: number;
  missingPost: string[];
  summary: LedgerLine | undefined;
  eventCounts: Record<string, number>;
};

/**
 * Compares the stream's tool calls with the ledger lines written during the run.
 *
 * Args:
 *   lines: The ledger lines added during the run.
 *   result: The run result; its tool_use ids are the ones that must be covered.
 */
export function coverage(lines: readonly LedgerLine[], result: AgentRunResult): Coverage {
  const toolUseIds = result.toolCalls.map((call) => call.toolUseId);
  const wanted = new Set(toolUseIds);
  const eventCounts: Record<string, number> = {};
  let preCount = 0;
  let postCount = 0;
  const posted = new Set<string>();
  for (const line of lines) {
    const event = text(line["event"]) ?? "unknown";
    eventCounts[event] = (eventCounts[event] ?? 0) + 1;
    const id = toolIdOf(line);
    if (id === undefined || !wanted.has(id)) continue;
    if (event === "PreToolUse") preCount += 1;
    if (event === "PostToolUse") {
      postCount += 1;
      posted.add(id);
    }
  }
  const summary = lines.find(
    (line) => line["event"] === "RunSummary" && line["run_id"] === result.runId,
  );
  return {
    toolUseIds,
    preCount,
    postCount,
    missingPost: toolUseIds.filter((id) => !posted.has(id)),
    summary,
    eventCounts,
  };
}

function summaryModels(summary: LedgerLine | undefined): string[] {
  const models = summary?.["models"];
  return Array.isArray(models) ? models.filter((m): m is string => typeof m === "string") : [];
}

function modelOfCall(summary: LedgerLine | undefined, id: string): string | undefined {
  const calls = summary?.["tool_calls"];
  if (!Array.isArray(calls)) return undefined;
  for (const call of calls as unknown[]) {
    if (call !== null && typeof call === "object") {
      const entry = call as LedgerLine;
      if (entry["tool_use_id"] === id) return text(entry["model"]);
    }
  }
  return undefined;
}

function commandOf(line: LedgerLine): string | undefined {
  const input = line["tool_input"];
  if (input === null || typeof input !== "object") return undefined;
  return text((input as LedgerLine)["command"]);
}

function ranLine(line: LedgerLine, summary: LedgerLine | undefined): string {
  const command = commandOf(line);
  const id = toolIdOf(line) ?? "(no id)";
  const model = modelOfCall(summary, id) ?? "(model not in the RunSummary)";
  const shown = command === undefined ? "(no command recorded)" : JSON.stringify(command);
  const tool = text(line["tool_name"]) ?? "an unnamed tool";
  const when = text(line["ts"]) ?? "an unknown time";
  return `ran ${shown} with ${tool} at ${when} (tool_use_id ${id}), issued by model ${model}`;
}

function decisionLines(lines: readonly LedgerLine[]): string[] {
  const decisions = lines.filter((line) => line["event"] === "Decision");
  if (decisions.length === 0) return ["no decision line recorded, so why is not answered"];
  return decisions.map((decision) => {
    const what = text(decision["what"]) ?? "(no text)";
    return `decision: ${what}; why: ${text(decision["why"]) ?? "(no text)"}`;
  });
}

/**
 * Answers "what did the agent run, with which model, and why?" from ledger lines alone.
 *
 * Returns:
 *   One line per command in ledger order, the model(s) from the RunSummary, one line per
 *   Decision line (or that none was recorded), and the reasoning-summary status.
 */
export function answerFromLedger(
  lines: readonly LedgerLine[],
  summary: LedgerLine | undefined,
): string[] {
  const models = summaryModels(summary);
  return [
    ...lines.filter((line) => line["event"] === "PostToolUse").map((l) => ranLine(l, summary)),
    `RunSummary models: ${models.length === 0 ? "(none)" : models.join(", ")}`,
    ...decisionLines(lines),
    "reasoning summary: absent; no stream provided one and none is invented",
  ];
}
