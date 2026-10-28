import { describe, expect, test } from "vitest";

import { configErrorText } from "@/ui/target-list";

describe("configErrorText", () => {
  test("names the earlier version when studioPath is missing", () => {
    const error =
      '[ { "expected": "string", "code": "invalid_type", "path": [ "studioPath" ], ' +
      '"message": "Invalid input: expected string, received undefined" } ]';
    const text = configErrorText("app", error);
    expect(text.summary).toMatch(/earlier version/);
    expect(text.hint).toMatch(/Onboard the repo again/);
    expect(text.hint).toMatch(/<repo>\/\.work/);
  });

  test("names the earlier version when only usage is invalid", () => {
    const text = configErrorText("app", '[ { "path": [ "usage" ], "code": "invalid_value" } ]');
    expect(text.summary).toMatch(/earlier version/);
  });

  test("shows any other error as it is, with the file to fix", () => {
    const text = configErrorText("bad", "Invalid JSON in bad.json");
    expect(text.summary).toBe("Invalid JSON in bad.json");
    expect(text.hint).toBe("Fix or remove ~/.harness-studio/targets/bad.json, then reload.");
  });
});
