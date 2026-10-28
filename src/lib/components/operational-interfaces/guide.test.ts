import { describe, expect, test } from "vitest";

import { operationalInterfacesConfigSchema } from "@/lib/components/operational-interfaces/config";
import type { OperationalInterfacesConfig } from "@/lib/components/operational-interfaces/config";
import { proposeSettings } from "@/lib/components/operational-interfaces/guide";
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
    containerEngine: "podman",
  };
}

function settingsFor(adapter: "compose" | "no-runtime"): OperationalInterfacesConfig {
  return proposeSettings(target(adapter)).settings as OperationalInterfacesConfig;
}

describe("operational interfaces proposeSettings", () => {
  test("compose keeps the log tail, using the target's container engine", () => {
    const example = settingsFor("compose");
    expect(example.commands.map((c) => c.name)).toEqual(["test", "logs", "build"]);
    expect(example.commands[1]?.command).toBe("podman compose logs --tail 100");
  });

  test("no-runtime has no compose recipe", () => {
    const example = settingsFor("no-runtime");
    expect(example.commands.map((c) => c.name)).toEqual(["test", "build"]);
    expect(JSON.stringify(example)).not.toMatch(/compose/);
  });

  test.each(["compose", "no-runtime"] as const)("%s example passes the schema", (adapter) => {
    const parsed = operationalInterfacesConfigSchema.safeParse(settingsFor(adapter));
    expect(parsed.success).toBe(true);
  });
});
