import { describe, expect, test } from "vitest";

import { type ComponentName, listComponents } from "@/lib/components/registry";
import {
  cappedSettingsSchema,
  COMMAND_PATTERN,
  envelopeSchema,
  MAX_SERIALIZED_CHARS,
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

/** The longest member of a string enum, as a worst case fills it. */
function longestString(values: unknown[]): string {
  let longest = "";
  for (const value of values) {
    if (typeof value === "string" && value.length > longest.length) longest = value;
  }
  return longest;
}

function longestSerialized(candidates: unknown[]): unknown {
  let longest: unknown;
  let size = -1;
  for (const candidate of candidates) {
    const length = JSON.stringify(candidate).length;
    if (length > size) {
      longest = candidate;
      size = length;
    }
  }
  return longest;
}

function largestString(node: Node, path: string): string {
  if ("const" in node) return String(node["const"]);
  if (Array.isArray(node["enum"])) return longestString(node["enum"]);
  const maxLength = node["maxLength"];
  if (typeof maxLength !== "number") throw new Error(`${path}: string without maxLength`);
  return "x".repeat(maxLength);
}

function largestArray(node: Node, path: string): unknown[] {
  const maxItems = node["maxItems"];
  if (typeof maxItems !== "number") throw new Error(`${path}: array without maxItems`);
  const items = node["items"];
  if (typeof items !== "object" || items === null) throw new Error(`${path}: array without items`);
  return Array.from({ length: maxItems }, () => largestValue(items as Node, `${path}/*`));
}

function largestObject(node: Node, path: string): Record<string, unknown> {
  const properties = (node["properties"] ?? {}) as Record<string, Node>;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(properties)) {
    out[key] = largestValue(child, `${path}/${key}`);
  }
  return out;
}

function largestScalar(node: Node, path: string): unknown {
  switch (node["type"]) {
    case "string":
      return largestString(node, path);
    case "number":
    case "integer":
      return 999;
    case "boolean":
      return true;
    default:
      throw new Error(`${path}: cannot size a node of type ${String(node["type"])}`);
  }
}

/** The biggest JSON value the schema node admits, with every optional field present. */
function largestValue(node: Node, path: string): unknown {
  const branches = (node["anyOf"] ?? node["oneOf"]) as Node[] | undefined;
  if (branches !== undefined) {
    return longestSerialized(branches.map((branch) => largestValue(branch, path)));
  }
  if (node["type"] === "object") return largestObject(node, path);
  if (node["type"] === "array") return largestArray(node, path);
  return largestScalar(node, path);
}

describe("every component's caps", () => {
  const components = listComponents().map((c) => [c.name as ComponentName, c] as const);

  test.each(components)("%s: the worst-case answer fits under the CLI cut", (name, component) => {
    const schema = envelopeSchema(name, component.propose.caps);
    const answer = largestValue(schema as Node, "");
    const size = JSON.stringify(answer).length;
    expect(size, `${name} worst case is ${size} characters`).toBeLessThan(MAX_SERIALIZED_CHARS);
  });

  test.each(components)(
    "%s: the envelope has no $schema and every object is closed",
    (name, component) => {
      const schema = envelopeSchema(name, component.propose.caps);
      expect(JSON.stringify(schema)).not.toContain('"$schema"');
      const closed = objectNodes(schema as Node).every(
        (node) => node["additionalProperties"] === false,
      );
      expect(closed).toBe(true);
    },
  );

  test.each(components)("%s: every caps pointer lands on a schema node", (name, component) => {
    const bare = JSON.stringify(cappedSettingsSchema(name, {}));
    for (const [pointer, cap] of Object.entries(component.propose.caps)) {
      const capped = JSON.stringify(cappedSettingsSchema(name, { [pointer]: cap }));
      expect(capped, `${name}: ${pointer} changed nothing`).not.toBe(bare);
      for (const [key, value] of Object.entries(cap)) {
        const fragment = `"${key}":${JSON.stringify(value)}`;
        expect(capped, `${name}: ${pointer} did not set ${key}`).toContain(fragment);
      }
    }
  });

  test.each(components)("%s: command fields carry the command pattern", (name, component) => {
    const patterns = Object.entries(component.propose.caps)
      .filter(([pointer]) => /\/(command|probeCommand)$/.test(pointer))
      .map(([, cap]) => cap.pattern);
    expect(patterns.every((pattern) => pattern === COMMAND_PATTERN)).toBe(true);
    const withCommands = [
      "local-validation",
      "operational-interfaces",
      "context-management",
      "hooks",
    ];
    if (withCommands.includes(name)) expect(patterns.length).toBeGreaterThan(0);
  });
});
