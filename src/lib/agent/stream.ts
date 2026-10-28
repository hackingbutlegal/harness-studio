/**
 * Parses Claude Code's `--output-format stream-json --verbose` output into the typed account a
 * run result carries. Pure: lines in, a `ParsedStream` out. Lines this parser does not know
 * (rate limits, thinking-token estimates, non-JSON noise) are counted, never thrown on.
 */
import { z } from "zod";

import type {
  HookRun,
  PermissionDenial,
  TokenUsage,
  ToolCall,
  ToolResult,
} from "@/lib/agent/types";

/** Longest tool-result text kept per result; the raw stream keeps the rest. */
export const MAX_TOOL_RESULT_CHARS = 2000;

/** What the `result` line reported. */
export interface StreamResult {
  subtype: string;
  isError: boolean;
  costUsd: number | null;
  turns: number | null;
  usage: TokenUsage | null;
  text: string | null;
  /** Keys of `modelUsage`: canonical ids such as `claude-haiku-5-5`. */
  models: string[];
  permissionDenials: PermissionDenial[];
  /** The `structured_output` field, present when the run used `--json-schema`. */
  structuredOutput: unknown;
}

export interface ParsedStream {
  sessionId: string | null;
  claudeVersion: string | null;
  /** Models the stream reported: the result's `modelUsage` keys, else the messages' models. */
  models: string[];
  toolCalls: ToolCall[];
  toolResults: ToolResult[];
  hooks: HookRun[];
  result: StreamResult | null;
  /** Lines that were not JSON, had an unknown type, or did not match their type's shape. */
  skipped: number;
}

const initLine = z.looseObject({
  session_id: z.string(),
  model: z.string().optional(),
  claude_code_version: z.string().optional(),
});

const block = z.looseObject({ type: z.string() });

const toolUseBlock = z.looseObject({
  type: z.literal("tool_use"),
  id: z.string(),
  name: z.string(),
  input: z.unknown(),
});

const assistantLine = z.looseObject({
  message: z.looseObject({ model: z.string().optional(), content: z.array(block) }),
});

const toolResultBlock = z.looseObject({
  type: z.literal("tool_result"),
  tool_use_id: z.string(),
  content: z.unknown(),
  is_error: z.boolean().optional(),
});

const userLine = z.looseObject({
  message: z.looseObject({ content: z.union([z.string(), z.array(block)]) }),
});

const hookStartedLine = z.looseObject({
  hook_id: z.string(),
  hook_name: z.string(),
  hook_event: z.string(),
});

const hookResponseLine = hookStartedLine.extend({
  stdout: z.string().optional(),
  stderr: z.string().optional(),
  exit_code: z.number().nullable().optional(),
  outcome: z.string().nullable().optional(),
});

const usageShape = z.looseObject({
  input_tokens: z.number().optional(),
  output_tokens: z.number().optional(),
  cache_read_input_tokens: z.number().optional(),
  cache_creation_input_tokens: z.number().optional(),
});

const resultLine = z.looseObject({
  subtype: z.string(),
  is_error: z.boolean().optional(),
  total_cost_usd: z.number().optional(),
  num_turns: z.number().optional(),
  result: z.string().optional(),
  usage: usageShape.optional(),
  modelUsage: z.record(z.string(), z.unknown()).optional(),
  permission_denials: z
    .array(z.looseObject({ tool_name: z.string(), tool_input: z.unknown() }))
    .optional(),
  structured_output: z.unknown().optional(),
});

interface Acc {
  sessionId: string | null;
  claudeVersion: string | null;
  initModel: string | null;
  messageModels: string[];
  toolCalls: ToolCall[];
  toolResults: ToolResult[];
  hooks: Map<string, HookRun>;
  result: StreamResult | null;
}

type Handler = (line: Record<string, unknown>, acc: Acc) => boolean;

function onInit(line: Record<string, unknown>, acc: Acc): boolean {
  const parsed = initLine.safeParse(line);
  if (!parsed.success) return false;
  acc.sessionId = parsed.data.session_id;
  acc.claudeVersion = parsed.data.claude_code_version ?? null;
  acc.initModel = parsed.data.model ?? null;
  return true;
}

function onAssistant(line: Record<string, unknown>, acc: Acc): boolean {
  const parsed = assistantLine.safeParse(line);
  if (!parsed.success) return false;
  const model = parsed.data.message.model ?? acc.initModel ?? "unknown";
  if (!acc.messageModels.includes(model)) acc.messageModels.push(model);
  for (const raw of parsed.data.message.content) {
    const use = toolUseBlock.safeParse(raw);
    if (use.success) {
      acc.toolCalls.push({
        toolUseId: use.data.id,
        name: use.data.name,
        input: use.data.input,
        model,
      });
    }
  }
  return true;
}

/** Tool-result content is a string or a list of blocks; text blocks are joined. */
export function toolResultText(content: unknown): string {
  if (typeof content === "string") return content.slice(0, MAX_TOOL_RESULT_CHARS);
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const item of content) {
    const parsed = z.looseObject({ type: z.string(), text: z.string().optional() }).safeParse(item);
    if (!parsed.success) continue;
    parts.push(parsed.data.text ?? `[${parsed.data.type}]`);
  }
  return parts.join("\n").slice(0, MAX_TOOL_RESULT_CHARS);
}

function onUser(line: Record<string, unknown>, acc: Acc): boolean {
  const parsed = userLine.safeParse(line);
  if (!parsed.success) return false;
  const content = parsed.data.message.content;
  if (typeof content === "string") return true;
  for (const raw of content) {
    const result = toolResultBlock.safeParse(raw);
    if (!result.success) continue;
    acc.toolResults.push({
      toolUseId: result.data.tool_use_id,
      isError: result.data.is_error === true,
      content: toolResultText(result.data.content),
    });
  }
  return true;
}

function onHookStarted(line: Record<string, unknown>, acc: Acc): boolean {
  const parsed = hookStartedLine.safeParse(line);
  if (!parsed.success) return false;
  const { hook_id: hookId, hook_name: hookName, hook_event: event } = parsed.data;
  acc.hooks.set(hookId, {
    hookId,
    hookName,
    event,
    exitCode: null,
    outcome: null,
    stdout: "",
    stderr: "",
  });
  return true;
}

function onHookResponse(line: Record<string, unknown>, acc: Acc): boolean {
  const parsed = hookResponseLine.safeParse(line);
  if (!parsed.success) return false;
  const data = parsed.data;
  acc.hooks.set(data.hook_id, {
    hookId: data.hook_id,
    hookName: data.hook_name,
    event: data.hook_event,
    exitCode: data.exit_code ?? null,
    outcome: data.outcome ?? null,
    stdout: data.stdout ?? "",
    stderr: data.stderr ?? "",
  });
  return true;
}

function toUsage(usage: z.infer<typeof usageShape> | undefined): TokenUsage | null {
  if (usage === undefined) return null;
  return {
    input: usage.input_tokens ?? 0,
    output: usage.output_tokens ?? 0,
    cacheRead: usage.cache_read_input_tokens ?? 0,
    cacheCreation: usage.cache_creation_input_tokens ?? 0,
  };
}

function onResult(line: Record<string, unknown>, acc: Acc): boolean {
  const parsed = resultLine.safeParse(line);
  if (!parsed.success) return false;
  const data = parsed.data;
  acc.result = {
    subtype: data.subtype,
    isError: data.is_error === true,
    costUsd: data.total_cost_usd ?? null,
    turns: data.num_turns ?? null,
    usage: toUsage(data.usage),
    text: data.result ?? null,
    models: Object.keys(data.modelUsage ?? {}),
    permissionDenials: (data.permission_denials ?? []).map((denial) => ({
      toolName: denial.tool_name,
      toolInput: denial.tool_input,
    })),
    structuredOutput: data.structured_output ?? null,
  };
  return true;
}

const HANDLERS: Record<string, Handler> = {
  "system/init": onInit,
  "system/hook_started": onHookStarted,
  "system/hook_response": onHookResponse,
  assistant: onAssistant,
  user: onUser,
  result: onResult,
};

function jsonObject(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    // A non-JSON line is noise in the stream, counted as skipped by the caller.
    return null;
  }
}

function handlerFor(line: Record<string, unknown>): Handler | undefined {
  const type = line["type"];
  if (type === "system") return HANDLERS[`system/${String(line["subtype"])}`];
  return typeof type === "string" && !type.includes("/") ? HANDLERS[type] : undefined;
}

function modelsOf(acc: Acc): string[] {
  if (acc.result !== null && acc.result.models.length > 0) return acc.result.models;
  if (acc.messageModels.length > 0) return acc.messageModels;
  return acc.initModel === null ? [] : [acc.initModel];
}

/**
 * Parses raw stream lines into the typed account of a run.
 *
 * Args:
 *   lines: NDJSON lines as Claude Code wrote them, without trailing newlines.
 *
 * Returns:
 *   The session, tool calls and results, hook runs (each `hook_started` paired with its
 *   `hook_response` by `hook_id`), the result line, and how many lines were skipped.
 */
export function parseStream(lines: readonly string[]): ParsedStream {
  const acc: Acc = {
    sessionId: null,
    claudeVersion: null,
    initModel: null,
    messageModels: [],
    toolCalls: [],
    toolResults: [],
    hooks: new Map(),
    result: null,
  };
  let skipped = 0;
  for (const text of lines) {
    const line = jsonObject(text);
    const handler = line === null ? undefined : handlerFor(line);
    if (line === null || handler === undefined || !handler(line, acc)) skipped += 1;
  }
  return {
    sessionId: acc.sessionId,
    claudeVersion: acc.claudeVersion,
    models: modelsOf(acc),
    toolCalls: acc.toolCalls,
    toolResults: acc.toolResults,
    hooks: [...acc.hooks.values()],
    result: acc.result,
    skipped,
  };
}
