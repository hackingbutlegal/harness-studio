import { describe, expect, test } from "vitest";

import type { TargetConfig } from "@/lib/config/target-config";
import { diffLineKind, settingsOf, shortTime, withSettings, workPathOf } from "@/ui/settings";

const CONFIG: TargetConfig = {
  id: "t",
  repoPath: "/repo",
  label: "T",
  task: "task",
  agentInstructionFile: "CLAUDE.md",
  hooksFile: ".claude/settings.local.json",
  orchestration: { adapter: "no-runtime", handle: {} },
  readiness: [{ kind: "tool", run: { command: "curl --version" } }],
  commandAllowlist: [],
  containerEngine: "docker",
};

describe("settingsOf and withSettings", () => {
  test("Local Validation edits the readiness probes", () => {
    expect(settingsOf(CONFIG, "local-validation")).toBe(CONFIG.readiness);
    expect(withSettings(CONFIG, "local-validation", undefined)).toMatchObject({ readiness: [] });
  });

  test("other components edit their entry under components and leave the rest alone", () => {
    const value = { question: "q" };
    const next = withSettings(CONFIG, "external-integrations", value);
    expect(next["components"]).toEqual({ "external-integrations": value });
    expect(next["readiness"]).toBe(CONFIG.readiness);
    const back = withSettings(next as TargetConfig, "external-integrations", undefined);
    expect("components" in back).toBe(false);
    expect(settingsOf(CONFIG, "external-integrations")).toBeUndefined();
  });
});

describe("diffLineKind", () => {
  test.each([
    ["+++ b/x", "meta"],
    ["--- a/x", "meta"],
    ["@@ -1 +1 @@", "meta"],
    ["Index: x", "meta"],
    ["+added", "add"],
    ["-removed", "del"],
    [" same", "context"],
  ])("%j is %s", (line, kind) => {
    expect(diffLineKind(line)).toBe(kind);
  });
});

describe("workPathOf", () => {
  test("keeps only paths inside the repo's .work/", () => {
    expect(workPathOf("/repo", "/repo/.work/setup-record.md")).toBe(".work/setup-record.md");
    expect(workPathOf("/repo/", "/repo/.work/a.json")).toBe(".work/a.json");
    expect(workPathOf("/repo", "/repo/scripts/x.sh")).toBeNull();
    expect(workPathOf("/repo", "/repository/.work/a")).toBeNull();
  });
});

describe("shortTime", () => {
  test("shortens an ISO timestamp to minutes in UTC", () => {
    expect(shortTime("2026-10-27T23:06:22.218Z")).toBe("2026-10-27 23:06 UTC");
  });

  test("leaves text that is not a date unchanged", () => {
    expect(shortTime("never")).toBe("never");
  });
});
