import { describe, expect, it } from "vitest";

import { SMOKE_STRUCTURED_STREAM } from "@/lib/agent/claude-runner.fixtures";
import { MAX_TOOL_RESULT_CHARS, parseStream, toolResultText } from "@/lib/agent/stream";

const line = (value: unknown): string => JSON.stringify(value);

const INIT = line({
  type: "system",
  subtype: "init",
  session_id: "sess-1",
  model: "claude-haiku-5-5",
  claude_code_version: "2.1.312",
  tools: ["Bash"],
});

const BASH_CALL = line({
  type: "assistant",
  message: {
    model: "claude-haiku-5-5",
    content: [
      { type: "text", text: "running it" },
      { type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "echo hi" } },
    ],
  },
});

const BASH_RESULT = line({
  type: "user",
  message: {
    content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "hi", is_error: false }],
  },
});

const HOOK_STARTED = line({
  type: "system",
  subtype: "hook_started",
  hook_id: "h1",
  hook_name: "PostToolUse:Bash",
  hook_event: "PostToolUse",
});

const HOOK_RESPONSE = line({
  type: "system",
  subtype: "hook_response",
  hook_id: "h1",
  hook_name: "PostToolUse:Bash",
  hook_event: "PostToolUse",
  output: "logged\n",
  stdout: "logged\n",
  stderr: "",
  exit_code: 0,
  outcome: "success",
});

function resultLine(fields: Record<string, unknown>): string {
  return line({
    type: "result",
    subtype: "success",
    is_error: false,
    total_cost_usd: 0.0012,
    num_turns: 2,
    result: "done",
    usage: {
      input_tokens: 10,
      output_tokens: 4,
      cache_read_input_tokens: 100,
      cache_creation_input_tokens: 7,
    },
    modelUsage: { "claude-haiku-5-5": { costUSD: 0.0012 } },
    permission_denials: [],
    ...fields,
  });
}

describe("parseStream", () => {
  it("reads the real structured-output stream from the smoke run", () => {
    const parsed = parseStream(SMOKE_STRUCTURED_STREAM);
    expect(parsed.sessionId).toBe("9236bea4-c132-4806-a13c-9f7b219923a4");
    expect(parsed.claudeVersion).toBe("2.1.312");
    expect(parsed.models).toEqual(["claude-haiku-5-5"]);
    expect(parsed.result?.subtype).toBe("success");
    expect(parsed.result?.structuredOutput).toEqual({ word: "ok" });
    expect(parsed.toolCalls.map((call) => call.name)).toEqual(["StructuredOutput"]);
    expect(parsed.toolResults[0]?.content).toBe("Structured output provided successfully");
    expect(parsed.hooks).toEqual([
      expect.objectContaining({ hookName: "SessionStart:startup", exitCode: 0, stdout: "OK\n" }),
    ]);
    // thinking_tokens twice and rate_limit_event once are not part of the typed account
    expect(parsed.skipped).toBe(3);
  });

  it("extracts tool calls with their model, results, a paired hook run and the result", () => {
    const parsed = parseStream([
      INIT,
      BASH_CALL,
      HOOK_STARTED,
      HOOK_RESPONSE,
      BASH_RESULT,
      resultLine({}),
    ]);
    expect(parsed.toolCalls).toEqual([
      {
        toolUseId: "toolu_1",
        name: "Bash",
        input: { command: "echo hi" },
        model: "claude-haiku-5-5",
      },
    ]);
    expect(parsed.toolResults).toEqual([{ toolUseId: "toolu_1", isError: false, content: "hi" }]);
    expect(parsed.hooks).toEqual([
      {
        hookId: "h1",
        hookName: "PostToolUse:Bash",
        event: "PostToolUse",
        exitCode: 0,
        outcome: "success",
        stdout: "logged\n",
        stderr: "",
      },
    ]);
    expect(parsed.result).toMatchObject({
      costUsd: 0.0012,
      turns: 2,
      text: "done",
      isError: false,
      usage: { input: 10, output: 4, cacheRead: 100, cacheCreation: 7 },
      structuredOutput: null,
    });
    expect(parsed.skipped).toBe(0);
  });

  it("keeps a hook that started but never responded, with no exit code", () => {
    const parsed = parseStream([HOOK_STARTED]);
    expect(parsed.hooks).toEqual([
      expect.objectContaining({ hookId: "h1", exitCode: null, outcome: null }),
    ]);
  });
});

describe("parseStream edge cases", () => {
  it("reports permission denials and an errored tool result", () => {
    const denied = line({
      type: "user",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: "toolu_1",
            content: [{ type: "text", text: "blocked by hook: no sudo" }],
            is_error: true,
          },
        ],
      },
    });
    const parsed = parseStream([
      INIT,
      BASH_CALL,
      denied,
      resultLine({
        permission_denials: [
          { tool_name: "Bash", tool_use_id: "toolu_1", tool_input: { command: "sudo true" } },
        ],
      }),
    ]);
    expect(parsed.toolResults).toEqual([
      { toolUseId: "toolu_1", isError: true, content: "blocked by hook: no sudo" },
    ]);
    expect(parsed.result?.permissionDenials).toEqual([
      { toolName: "Bash", toolInput: { command: "sudo true" } },
    ]);
  });

  it("reads a budget error result", () => {
    const parsed = parseStream([
      INIT,
      resultLine({ subtype: "error_max_budget_usd", is_error: true, result: undefined }),
    ]);
    expect(parsed.result).toMatchObject({
      subtype: "error_max_budget_usd",
      isError: true,
      text: null,
    });
  });

  it("counts garbage, unknown types and malformed known types as skipped, never throws", () => {
    const parsed = parseStream([
      "not json at all",
      "[1,2,3]",
      "null",
      line({ type: "rate_limit_event", rate_limit_info: {} }),
      line({ type: "system", subtype: "thinking_tokens" }),
      line({ type: "system", subtype: "init" }),
      line({ type: "assistant", message: "nope" }),
      line({ type: "result" }),
      line({ type: "system/init", session_id: "x" }),
    ]);
    expect(parsed.skipped).toBe(9);
    expect(parsed.result).toBeNull();
    expect(parsed.sessionId).toBeNull();
  });

  it("falls back to the message models when there is no result line", () => {
    const parsed = parseStream([INIT, BASH_CALL]);
    expect(parsed.models).toEqual(["claude-haiku-5-5"]);
    expect(parseStream([INIT]).models).toEqual(["claude-haiku-5-5"]);
    expect(parseStream([]).models).toEqual([]);
  });
});

describe("toolResultText", () => {
  it("bounds long text and names non-text blocks", () => {
    expect(toolResultText("x".repeat(5000))).toHaveLength(MAX_TOOL_RESULT_CHARS);
    expect(toolResultText([{ type: "text", text: "a" }, { type: "image" }, 7])).toBe("a\n[image]");
    expect(toolResultText({ unexpected: true })).toBe("");
  });
});
