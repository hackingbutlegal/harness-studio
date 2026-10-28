import { describe, expect, test } from "vitest";

import type { TargetConfig } from "@/lib/config/target-config";
import {
  CONFIGURED_ENTRY_CHARS,
  CONFIGURED_MAX_CHARS,
  configuredSummary,
} from "@/lib/settings-proposal/configured";

const CFG: TargetConfig = {
  id: "demo",
  repoPath: "/repo",
  studioPath: "/repo_studio",
  usage: "run-from-studio",
  label: "Demo",
  task: "find flaws",
  agentInstructionFile: "CLAUDE.md",
  hooksFile: ".claude/settings.local.json",
  orchestration: { adapter: "no-runtime", handle: {} },
  readiness: [{ kind: "tool", run: { command: "node --version" } }],
  commandAllowlist: [],
  containerEngine: "docker",
  components: { hooks: { job: "control" }, memory: { threadsDir: "threads" } },
};

describe("configuredSummary", () => {
  test("lists saved settings in component order and skips the excluded one", () => {
    expect(configuredSummary(CFG, "memory")).toBe(
      '- local-validation: [{"kind":"tool","run":{"command":"node --version"}}]\n' +
        '- hooks: {"job":"control"}',
    );
    expect(configuredSummary({ ...CFG, readiness: [], components: {} })).toBeUndefined();
  });

  test("cuts long entries and the whole summary", () => {
    const long = { job: "control", denyPatterns: Array.from({ length: 40 }, (_, i) => `p${i}`) };
    const many = Object.fromEntries(
      ["hooks", "memory", "telemetry", "skills", "model-routing", "security-boundaries"].map(
        (name) => [name, { ...long, name }],
      ),
    );
    const summary = configuredSummary({ ...CFG, readiness: [], components: many as never }) ?? "";
    expect(summary.length).toBeLessThanOrEqual(CONFIGURED_MAX_CHARS);
    expect(summary.split("\n")[0]?.length).toBeLessThanOrEqual(CONFIGURED_ENTRY_CHARS + 20);
    expect(summary).toContain("[cut]");
  });
});
