import { describe, expect, test } from "vitest";

import type { ProbeResult } from "@/lib/adapters/types";
import { classifyReadiness } from "@/lib/components/local-validation/readiness";

function probe(kind: string, ok: boolean, output = ""): ProbeResult {
  return { kind, ok, output };
}

describe("classifyReadiness", () => {
  test("reach ok but normal-operation failing is blocked, not established", () => {
    const probes = [
      probe("reach", true, "200"),
      probe("tool", true),
      probe("normal-operation", false, "db down"),
    ];
    expect(classifyReadiness(probes)).toBe("blocked");
  });

  test("all probes ok is established", () => {
    const probes = [probe("reach", true), probe("tool", true), probe("normal-operation", true)];
    expect(classifyReadiness(probes)).toBe("established");
  });

  test("an empty probe list is not-established", () => {
    expect(classifyReadiness([])).toBe("not-established");
  });

  test("a missing tool probe is not-established even when the other two pass", () => {
    const probes = [probe("reach", true), probe("normal-operation", true)];
    expect(classifyReadiness(probes)).toBe("not-established");
  });

  test("reach failing is not-established, even when normal-operation also fails", () => {
    const probes = [
      probe("reach", false, "connection refused"),
      probe("tool", true),
      probe("normal-operation", false, "connection refused"),
    ];
    expect(classifyReadiness(probes)).toBe("not-established");
  });

  test("reach failing with normal-operation ok is not-established", () => {
    const probes = [probe("reach", false), probe("tool", true), probe("normal-operation", true)];
    expect(classifyReadiness(probes)).toBe("not-established");
  });

  test("one failing reach probe among several is not-established, not blocked", () => {
    const probes = [
      probe("reach", true),
      probe("reach", false),
      probe("tool", true),
      probe("normal-operation", false),
    ];
    expect(classifyReadiness(probes)).toBe("not-established");
  });

  test("every reach probe ok with normal-operation failing is blocked", () => {
    const probes = [
      probe("reach", true),
      probe("reach", true),
      probe("tool", true),
      probe("normal-operation", false),
    ];
    expect(classifyReadiness(probes)).toBe("blocked");
  });

  test("tool ok with normal-operation failing and no reach probe is not-established", () => {
    const probes = [probe("tool", true), probe("normal-operation", false)];
    expect(classifyReadiness(probes)).toBe("not-established");
  });

  test("a failing tool probe with reach and normal-operation ok is not-established", () => {
    const probes = [probe("reach", true), probe("tool", false), probe("normal-operation", true)];
    expect(classifyReadiness(probes)).toBe("not-established");
  });
});
