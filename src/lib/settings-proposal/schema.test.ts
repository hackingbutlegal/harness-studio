import { describe, expect, test } from "vitest";

import {
  cappedSettingsSchema,
  COMMAND_PATTERN,
  envelopeSchema,
  META_CAPS,
} from "@/lib/settings-proposal/schema";

type Node = Record<string, unknown>;

function isObjectNode(node: Node): boolean {
  return node["type"] === "object" || typeof node["properties"] === "object";
}

function childValues(node: Node): Node[] {
  return Object.values(node)
    .flatMap((value) => (Array.isArray(value) ? value : [value]))
    .filter((value): value is Node => value !== null && typeof value === "object");
}

function objectNodes(node: Node, found: Node[] = []): Node[] {
  if (isObjectNode(node)) found.push(node);
  for (const child of childValues(node)) objectNodes(child, found);
  return found;
}

describe("cappedSettingsSchema", () => {
  test("drops $schema and closes every object, union branches included", () => {
    const schema = cappedSettingsSchema("local-validation", {});
    expect(schema["$schema"]).toBeUndefined();
    const objects = objectNodes(schema);
    expect(objects.length).toBeGreaterThan(2);
    expect(objects.every((node) => node["additionalProperties"] === false)).toBe(true);
  });

  test("applies caps by pointer, with * for array items", () => {
    const schema = cappedSettingsSchema("operational-interfaces", {
      "/commands": { maxItems: 6 },
      "/commands/*/command": { maxLength: 80, pattern: COMMAND_PATTERN },
    }) as { properties: { commands: Node & { items: { properties: Record<string, Node> } } } };
    expect(schema.properties.commands["maxItems"]).toBe(6);
    const command = schema.properties.commands.items.properties["command"];
    expect(command).toMatchObject({ maxLength: 80, pattern: COMMAND_PATTERN });
  });

  test("reaches a property inside every branch of a union", () => {
    const schema = cappedSettingsSchema("local-validation", {
      "/*/run/command": { maxLength: 80 },
    });
    const run = (schema["items"] as Node)["properties"] as Record<string, Node>;
    const branches = run["run"]?.["anyOf"] as Node[];
    const commandBranch = branches.find((b) => "command" in (b["properties"] as Node));
    const properties = (commandBranch?.["properties"] ?? {}) as Record<string, Node>;
    expect(properties["command"]?.["maxLength"]).toBe(80);
  });

  test("the command pattern refuses shell syntax and accepts plain argv", () => {
    const re = new RegExp(COMMAND_PATTERN);
    expect(re.test("pnpm test")).toBe(true);
    expect(re.test('git log --format="%h %s"')).toBe(true);
    expect(re.test("pnpm test | tail")).toBe(false);
    expect(re.test("A=1 pnpm test && echo $HOME")).toBe(false);
  });

  test("throws for a component without settings", () => {
    expect(() => cappedSettingsSchema("nope" as never, {})).toThrow("no settings schema");
  });
});

describe("envelopeSchema", () => {
  test("wraps the settings with the three capped lists and nothing else", () => {
    const schema = envelopeSchema("memory", {});
    expect(schema["required"]).toEqual(["settings", "observed", "assumptions", "open_questions"]);
    expect(schema["additionalProperties"]).toBe(false);
    const props = schema["properties"] as Record<string, Node>;
    expect(props["observed"]).toEqual({
      type: "array",
      maxItems: META_CAPS.observed.maxItems,
      items: { type: "string", maxLength: META_CAPS.observed.maxLength },
    });
    expect((props["settings"] as Node)["type"]).toBe("object");
  });
});
