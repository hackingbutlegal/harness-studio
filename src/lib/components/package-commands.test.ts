import { describe, expect, test } from "vitest";

import { managerOf, scriptCommand } from "@/lib/components/package-commands";
import type { DetectedFacts } from "@/lib/config/target-config";

function facts(
  packageManager: DetectedFacts["packageManager"],
  scripts: Record<string, string>,
): DetectedFacts {
  return {
    packageScripts: scripts,
    packageManager,
    languages: [],
    languageDirs: {},
    runMethod: "no-runtime",
    instructionFile: { path: "CLAUDE.md", existed: false },
    tools: { semgrep: false, just: false },
    originRemote: null,
    detectedAt: "2026-10-28T00:00:00.000Z",
  };
}

describe("scriptCommand", () => {
  test("uses the detected manager", () => {
    expect(scriptCommand(facts("pnpm", { lint: "x" }), "lint")).toBe("pnpm lint");
    expect(scriptCommand(facts("yarn", { test: "x" }), "test")).toBe("yarn test");
  });

  test("npm runs named scripts through run, but test directly", () => {
    expect(scriptCommand(facts("npm", { lint: "x", test: "y" }), "lint")).toBe("npm run lint");
    expect(scriptCommand(facts("npm", { test: "y" }), "test")).toBe("npm test");
  });

  test("no detected package manager yields no command, even for an existing script", () => {
    expect(scriptCommand(facts("none", { test: "x", lint: "y" }), "test")).toBeUndefined();
    expect(scriptCommand(facts("none", { test: "x", lint: "y" }), "lint")).toBeUndefined();
  });

  test("managerOf names npm when none was detected", () => {
    expect(managerOf(facts("none", {}))).toBe("npm");
  });

  test("a missing script, or an inherited property name, yields nothing", () => {
    expect(scriptCommand(facts("pnpm", {}), "test")).toBeUndefined();
    expect(scriptCommand(facts("pnpm", {}), "constructor")).toBeUndefined();
  });
});
