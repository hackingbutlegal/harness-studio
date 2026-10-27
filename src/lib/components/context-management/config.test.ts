import { describe, expect, test } from "vitest";

import {
  contextManagementConfigSchema,
  type ContextFilter,
} from "@/lib/components/context-management/config";

const GREP: ContextFilter = {
  name: "errors",
  question: "Which errors did the api log?",
  command: "docker compose logs --no-color api",
  filter: { kind: "grep", pattern: "ERROR|FATAL" },
  predicate: { kind: "contains", text: "ERROR" },
};

const JQ: ContextFilter = {
  name: "ports",
  question: "Which ports are published?",
  command: "docker compose ps --format json",
  filter: { kind: "jq", expr: "[.[].Publishers[]?.PublishedPort]" },
  predicate: { kind: "jq", test: "index(8080) != null" },
};

function issues(filters: unknown): string {
  const parsed = contextManagementConfigSchema.safeParse({ filters });
  return parsed.success ? "" : parsed.error.issues.map((issue) => issue.message).join("; ");
}

describe("contextManagementConfigSchema", () => {
  test("accepts grep and jq filters", () => {
    expect(contextManagementConfigSchema.parse({ filters: [GREP, JQ] }).filters).toHaveLength(2);
  });

  test("requires at least one filter", () => {
    expect(issues([])).not.toBe("");
  });

  test("rejects two filters with the same name, naming it", () => {
    expect(issues([GREP, { ...JQ, name: "errors" }])).toContain('duplicate filter name "errors"');
  });

  test("rejects a name that is not a lowercase slug", () => {
    expect(issues([{ ...GREP, name: "../x" }])).toContain("lowercase");
  });

  test("rejects a command that cannot be split into argv", () => {
    expect(issues([{ ...GREP, command: "docker 'unterminated" }])).toContain("unterminated");
  });

  test("rejects a command whose first word is NAME=value, which env would read as a variable", () => {
    expect(issues([{ ...GREP, command: "COMPOSE_FILE=x.yml docker compose logs" }])).toContain(
      "first word",
    );
    expect(issues([{ ...GREP, command: "docker compose logs --tail=50" }])).toBe("");
  });

  test("rejects a grep pattern that spans lines", () => {
    const filter = { ...GREP, filter: { kind: "grep", pattern: "ERROR\nWARN" } };
    expect(issues([filter])).toContain("one line");
  });

  test("rejects a jq program or test that jq would read as an option", () => {
    const expr = { ...JQ, filter: { kind: "jq", expr: " -.count" } };
    expect(issues([expr])).toContain("option");
    const test_ = { ...JQ, predicate: { kind: "jq", test: "-1 < .count" } };
    expect(issues([test_])).toContain("option");
  });
});
