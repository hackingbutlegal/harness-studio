import { describe, expect, test } from "vitest";

import { operationalInterfacesConfigSchema } from "@/lib/components/operational-interfaces/config";

const changes = { name: "changes", command: "git status --short", description: "List changes" };

function issues(raw: unknown): string[] {
  const parsed = operationalInterfacesConfigSchema.safeParse(raw);
  if (parsed.success) return [];
  return parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
}

describe("operationalInterfacesConfigSchema", () => {
  test("accepts named commands with an optional safe flag", () => {
    const raw = { commands: [changes, { ...changes, name: "logs", safe: true }] };
    expect(operationalInterfacesConfigSchema.parse(raw)).toEqual(raw);
  });

  test("requires at least one command", () => {
    expect(issues({ commands: [] }).join(" ")).toMatch(/^commands: /);
  });

  test("rejects a duplicate name at the second entry", () => {
    const found = issues({ commands: [changes, { ...changes, command: "git log" }] });
    expect(found).toEqual([
      'commands.1.name: duplicate command name "changes"; ' + "each recipe needs its own name",
    ]);
  });

  test.each(["status", "lab-up", "readiness", "stop", "gh-fact"])(
    "rejects the reserved name %s",
    (name) => {
      expect(issues({ commands: [{ ...changes, name }] }).join(" ")).toMatch(
        /^commands\.0\.name: name is reserved/,
      );
    },
  );

  test.each(["filter-logs", "scan-x", "filter-", "scan-"])(
    "rejects %s, whose prefix another component's scripts use",
    (name) => {
      expect(issues({ commands: [{ ...changes, name }] })).toEqual([
        "commands.0.name: name must not start with filter- or scan-: Context Management " +
          "generates scripts/filter-<name>.sh and Deterministic Tools scripts/scan-<id>.sh",
      ]);
    },
  );

  test.each(["filter", "scanner", "logs-filter-x"])("accepts the name %s", (name) => {
    expect(issues({ commands: [{ ...changes, name }] })).toEqual([]);
  });

  test.each(["1st", "Logs", "-x", "a_b", "", "a".repeat(41)])("rejects the name %j", (name) => {
    expect(issues({ commands: [{ ...changes, name }] }).join(" ")).toMatch(/commands\.0\.name/);
  });

  test("rejects a command the tokenizer cannot split, with its reason", () => {
    const found = issues({ commands: [{ ...changes, command: "grep 'unterminated" }] });
    expect(found.join(" ")).toMatch(/commands\.0\.command: unterminated ' quote/);
    expect(found.join(" ")).toMatch(/plain argv/);
    expect(issues({ commands: [{ ...changes, command: "   " }] }).join(" ")).toMatch(
      /empty command/,
    );
  });

  test("rejects a harness-studio marker in a command or a description", () => {
    const marker = "<!-- /harness-studio:local-validation -->";
    expect(issues({ commands: [{ ...changes, description: marker }] }).join(" ")).toMatch(
      /commands\.0\.description: must not contain a harness-studio marker/,
    );
    expect(issues({ commands: [{ ...changes, command: `echo ${marker}` }] }).join(" ")).toMatch(
      /commands\.0\.command: must not contain a harness-studio marker/,
    );
  });
});
