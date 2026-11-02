import { describe, expect, test } from "vitest";

import { EXAMPLE_CONFIG, hooksConfigSchema } from "@/lib/components/hooks/config";

describe("hooksConfigSchema", () => {
  test("accepts the example and each bare job", () => {
    expect(hooksConfigSchema.safeParse(EXAMPLE_CONFIG).success).toBe(true);
    for (const job of ["control", "enrich", "observe", "handoff"]) {
      expect(hooksConfigSchema.safeParse({ job }).success).toBe(true);
    }
  });

  test("rejects a field that belongs to another job", () => {
    expect(hooksConfigSchema.safeParse({ job: "enrich", logFile: "x" }).success).toBe(false);
  });

  test("rejects a deny pattern that is not a regular expression", () => {
    const parsed = hooksConfigSchema.safeParse({ job: "control", denyPatterns: ["("] });
    expect(parsed.success).toBe(false);
  });

  test.each(["/etc/passwd", "../outside.md", "a/../../b", "a\nb"])(
    "rejects the context file %j that leaves the repo or breaks a line",
    (contextFile) => {
      expect(hooksConfigSchema.safeParse({ job: "enrich", contextFile }).success).toBe(false);
    },
  );

  test("rejects a handoff directory outside the repo", () => {
    expect(hooksConfigSchema.safeParse({ job: "handoff", handoffDir: "/tmp" }).success).toBe(false);
    expect(hooksConfigSchema.safeParse({ job: "handoff", handoffDir: "notes" }).success).toBe(true);
  });

  test("rejects a log file outside the repo", () => {
    expect(hooksConfigSchema.safeParse({ job: "observe", logFile: "../x.jsonl" }).success).toBe(
      false,
    );
  });
});
