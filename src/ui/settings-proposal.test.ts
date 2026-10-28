import { describe, expect, test } from "vitest";

import type { ProposalRecord } from "@/lib/settings-proposal/record";
import { proposalStatus, proposalSummary, proposalText } from "@/ui/settings-proposal";

const RECORD: ProposalRecord = {
  component: "hooks",
  job_id: "j1",
  captured_at: "2026-10-28T12:00:00.000Z",
  target_revision: "abc",
  origin: "run",
  settings: { job: "control" },
  valid: true,
  errors: {},
  warnings: {},
  sources: { "/job": "agent" },
  observed: [],
  assumptions: [],
  open_questions: [],
  note: null,
  run: {
    model: "sonnet",
    models: ["claude-sonnet-5-5"],
    cost_usd: 0.2149,
    turns: 12,
    outcome: "success",
    stream_path: null,
  },
  code_graph: { available: false, reason: "no index", chars: 0 },
  prompt_chars: 5000,
};

describe("proposalSummary", () => {
  test("names the model, cost, turns and outcome", () => {
    expect(proposalSummary(RECORD)).toBe("claude-sonnet-5-5, $0.21, 12 turns, success");
    const bare = { ...RECORD, run: { ...RECORD.run, models: [], cost_usd: null, turns: null } };
    expect(proposalSummary(bare)).toBe("sonnet, cost unknown, success");
  });
});

describe("proposalText and proposalStatus", () => {
  test("pretty prints settings and is empty without them", () => {
    expect(proposalText(RECORD)).toBe('{\n  "job": "control"\n}');
    expect(proposalText({ ...RECORD, settings: null })).toBe("");
  });

  test("tells the user what to do next", () => {
    expect(proposalStatus(RECORD)).toBe(
      "Proposal filled in; nothing is saved until you press Save settings.",
    );
    expect(proposalStatus({ ...RECORD, errors: { "/a": "x" } })).toBe(
      "1 field needs attention before saving.",
    );
    expect(proposalStatus({ ...RECORD, warnings: { "/a": "x", "/b": "y" } })).toContain(
      "2 warnings to review",
    );
    expect(proposalStatus({ ...RECORD, origin: "none", note: "budget-exceeded" })).toBe(
      "Claude did not return settings: budget-exceeded.",
    );
  });
});
