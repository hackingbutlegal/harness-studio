import { describe, expect, test } from "vitest";

import {
  deterministicToolsConfigSchema,
  EXAMPLE_CONFIG,
  isScanRoot,
} from "@/lib/components/deterministic-tools/config";
import { parseTargetConfig } from "@/lib/config/target-config";

describe("isScanRoot", () => {
  test("accepts normalized repo-relative roots, including the whole repo", () => {
    for (const path of ["src", "src/Api", ".", "a.b/c", "src/Core/Jobs/Runner.cs"]) {
      expect(isScanRoot(path), path).toBe(true);
    }
  });

  test("refuses absolute, escaping, unnormalized, option-like and control-char paths", () => {
    for (const path of [
      "",
      "/src",
      "..",
      "../src",
      "src/../../etc",
      "./src",
      "src/",
      "src//Api",
      "-rf",
      "--config=x",
      "src\\Api",
      "src\nApi",
      "src\0",
    ]) {
      expect(isScanRoot(path), JSON.stringify(path)).toBe(false);
    }
  });
});

describe("deterministicToolsConfigSchema", () => {
  test("the shipped example is a valid config", () => {
    expect(deterministicToolsConfigSchema.parse(EXAMPLE_CONFIG)).toEqual(EXAMPLE_CONFIG);
  });

  test("a target config is refused when a scan root escapes the repo", () => {
    const target = {
      id: "demo",
      repoPath: "/repo",
      studioPath: "/repo_studio",
      usage: "run-from-studio",
      label: "Demo",
      task: "inventory",
      agentInstructionFile: "CLAUDE.md",
      hooksFile: ".claude/settings.json",
      orchestration: { adapter: "no-runtime", handle: {} },
      readiness: [],
      commandAllowlist: [],
      containerEngine: "docker",
      components: { "deterministic-tools": { ...EXAMPLE_CONFIG, paths: ["../other"] } },
    };
    expect(() => parseTargetConfig(target)).toThrow(/paths must be repo-relative/);
  });
});
