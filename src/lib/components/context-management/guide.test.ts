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
      "git status --porcelain=v2 --branch",
      "git log -20",
    ]);
    expect(JSON.stringify(example)).not.toMatch(/compose/);
  });

  test("the git filters cut a clean checkout's output and keep the answer", () => {
    const patterns = settingsFor("no-runtime").filters.map((f) =>
      f.filter.kind === "grep" ? f.filter.pattern : "",
    );
    const keep = (pattern: string, text: string) =>
      text.split("\n").filter((line) => new RegExp(pattern).test(line));
    const cleanStatus = "# branch.oid 0123abc\n# branch.head main\n";
    expect(keep(patterns[0] ?? "", cleanStatus)).toEqual(["# branch.head main"]);
    const oneCommit = "commit 0123abc\nAuthor: A <a@b>\nDate:   Mon\n\n    init\n";
    expect(keep(patterns[1] ?? "", oneCommit)).toEqual(["commit 0123abc", "    init"]);
  });

  test.each(["compose", "no-runtime"] as const)("%s example passes the schema", (adapter) => {
    const parsed = contextManagementConfigSchema.safeParse(settingsFor(adapter));
    expect(parsed.success).toBe(true);
  });
});
