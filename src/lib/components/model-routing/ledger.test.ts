import { describe, expect, test } from "vitest";

import { aliasOf, classifyModels, readRunSummaries } from "@/lib/components/model-routing/ledger";

function line(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    event: "RunSummary",
    run_id: "r1",
    task_type: "harness-check",
    outcome: "success",
    model_requested: "haiku",
    models: ["claude-haiku-5-5"],
    cost_usd: 0.001,
    ...overrides,
  });
}

describe("aliasOf", () => {
  test.each([
    ["claude-haiku-5-5", "haiku"],
    ["claude-sonnet-5-5", "sonnet"],
    ["claude-opus-5-5", "opus"],
    ["claude-fable-5-1", "fable"],
    ["claude-haiku-4-5-20251001", "haiku"],
  ])("maps %s to %s", (id, alias) => {
    expect(aliasOf(id)).toBe(alias);
  });

  test.each(["", "haiku", "gpt-5", "claude-mystery-1", "my-claude-opus-5"])(
    "returns undefined for %j",
    (id) => {
      expect(aliasOf(id)).toBeUndefined();
    },
  );
});

describe("readRunSummaries", () => {
  test("returns only RunSummary lines and skips bad ones", () => {
    const text = [
      line({ run_id: "a" }),
      "",
      "not json",
      "[1,2]",
      JSON.stringify({ event: "Decision", run_id: "b" }),
      line({ run_id: "c", models: "claude-haiku-5-5" }),
      line({ run_id: "d", model_requested: "gpt" }),
      line({ run_id: "e", extra: "kept" }),
    ].join("\n");
    expect(readRunSummaries(text).map((s) => s.run_id)).toEqual(["a", "e"]);
  });

  test("returns nothing for an empty ledger", () => {
    expect(readRunSummaries("")).toEqual([]);
  });

  test("reads a final line without a trailing newline", () => {
    expect(readRunSummaries(`${line({ run_id: "x" })}`)).toHaveLength(1);
  });
});

describe("classifyModels", () => {
  const band = { floor: "haiku", ceiling: "sonnet" } as const;

  test("within the band reports the most capable alias", () => {
    expect(classifyModels(["claude-haiku-5-5", "claude-sonnet-5-5"], band)).toEqual({
      kind: "within",
      aliases: ["haiku", "sonnet"],
      top: "sonnet",
    });
  });

  test("names the first model above the ceiling", () => {
    expect(classifyModels(["claude-haiku-5-5", "claude-opus-5-5"], band)).toEqual({
      kind: "outside",
      model: "claude-opus-5-5",
      alias: "opus",
    });
  });

  test("names a model below the floor", () => {
    const sonnetOnly = { floor: "sonnet", ceiling: "opus" } as const;
    expect(classifyModels(["claude-haiku-5-5"], sonnetOnly).kind).toBe("outside");
  });

  test("names an unknown id", () => {
    expect(classifyModels(["claude-mystery-1"], band)).toEqual({
      kind: "unknown",
      model: "claude-mystery-1",
    });
  });

  test("an empty list is empty, not within", () => {
    expect(classifyModels([], band)).toEqual({ kind: "empty" });
  });
});
