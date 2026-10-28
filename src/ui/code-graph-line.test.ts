import { describe, expect, test } from "vitest";

import type { CodeGraphView } from "@/lib/settings-proposal/code-graph/status";
import { codeGraphLine } from "@/ui/code-graph-line";

const HEAD = "def5678" + "0".repeat(33);
const INDEXED = "abc1234" + "0".repeat(33);

function view(overrides: Partial<CodeGraphView>): CodeGraphView {
  return {
    status: "missing",
    indexedCommit: null,
    indexedAt: null,
    nodes: null,
    processes: null,
    headCommit: HEAD,
    reason: null,
    ...overrides,
  };
}

describe("codeGraphLine", () => {
  test("current names the commit and the counts with thousands separators", () => {
    const line = codeGraphLine(
      view({ status: "current", indexedCommit: HEAD, nodes: 2607, processes: 140 }),
    );
    expect(line).toBe("current at def5678, 2,607 symbols, 140 flows");
  });

  test("current without stats says the counts are unknown", () => {
    expect(codeGraphLine(view({ status: "current", indexedCommit: HEAD }))).toBe(
      "current at def5678, unknown symbols, unknown flows",
    );
  });

  test("stale names both commits", () => {
    expect(codeGraphLine(view({ status: "stale", indexedCommit: INDEXED }))).toBe(
      "stale: indexed abc1234, repo at def5678",
    );
    expect(
      codeGraphLine(view({ status: "stale", indexedCommit: INDEXED, headCommit: "unknown" })),
    ).toBe("stale: indexed abc1234, repo at unknown");
  });

  test("missing reads not indexed, with the reason when a record exists but is unusable", () => {
    expect(codeGraphLine(view({}))).toBe("not indexed");
    expect(codeGraphLine(view({ reason: ".gitnexus/meta.json is not valid JSON" }))).toBe(
      "not indexed (.gitnexus/meta.json is not valid JSON)",
    );
  });
});
