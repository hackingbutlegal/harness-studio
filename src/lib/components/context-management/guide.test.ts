import { describe, expect, test } from "vitest";

import { contextManagementConfigSchema } from "@/lib/components/context-management/config";
import type { ContextManagementConfig } from "@/lib/components/context-management/config";
import { proposeSettings } from "@/lib/components/context-management/guide";
import type { TargetConfig } from "@/lib/config/target-config";

function target(adapter: "compose" | "no-runtime"): TargetConfig {
  return {
    id: "t",
    repoPath: "/repo",
    studioPath: "/repo_studio",
    usage: "run-from-studio",
    label: "t",
    task: "t",
    agentInstructionFile: "CLAUDE.md",
    hooksFile: ".claude/settings.json",
    orchestration: { adapter, handle: {} },
    readiness: [],
    commandAllowlist: [],
    containerEngine: "docker",
  };
}

function settingsFor(adapter: "compose" | "no-runtime"): ContextManagementConfig {
  return proposeSettings(target(adapter)).settings as ContextManagementConfig;
}

describe("context management proposeSettings", () => {
  test("compose keeps the container state and error filters", () => {
    const names = settingsFor("compose").filters.map((f) => f.name);
    expect(names).toEqual(["container-state", "errors"]);
  });

  test("no-runtime filters git output, not containers", () => {
    const example = settingsFor("no-runtime");
    expect(example.filters.map((f) => f.command)).toEqual([
      "git status --porcelain --branch",
      "git log --oneline -20",
    ]);
    expect(JSON.stringify(example)).not.toMatch(/compose/);
  });

  test.each(["compose", "no-runtime"] as const)("%s example passes the schema", (adapter) => {
    const parsed = contextManagementConfigSchema.safeParse(settingsFor(adapter));
    expect(parsed.success).toBe(true);
  });
});
