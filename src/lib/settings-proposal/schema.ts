/**
 * The structured-output schema for a settings proposal: the component's own JSON schema with
 * size caps applied, wrapped in the envelope. Claude Code 2.1.312 cuts a StructuredOutput
 * call at about 4 KiB, so the caps bound the whole answer (keys and quoting included) under
 * about 3.2 KiB; the prompt states the same numbers in words.
 */
import { z } from "zod";

import type { FieldCap } from "@/lib/components/types";
import type { ComponentName } from "@/lib/components/registry";
import { componentConfigSchema } from "@/lib/config/target-config";

export const META_CAPS = {
  observed: { maxItems: 4, maxLength: 100 },
  assumptions: { maxItems: 3, maxLength: 80 },
  open_questions: { maxItems: 2, maxLength: 80 },
} as const;

/** The size the prompt tells the model to stay under, in characters of the whole object. */
export const MAX_ANSWER_CHARS = 2800;

/** The size a worst-case answer must stay under; the CLI's cut sits around 3967. */
export const MAX_SERIALIZED_CHARS = 3277;

/** Forbids shell syntax in a command the app runs without a shell. */
export const COMMAND_PATTERN = "^[^|&;<>$`\\\\\\n]+$";

type SchemaNode = Record<string, unknown>;

function isNode(value: unknown): value is SchemaNode {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nodeList(value: unknown): SchemaNode[] {
  if (Array.isArray(value)) return value.filter(isNode);
  if (isNode(value)) return Object.values(value).filter(isNode);
  return [];
}

/** The union branches of a node, if any. */
function branchesOf(node: SchemaNode): SchemaNode[] {
  return [...nodeList(node["anyOf"]), ...nodeList(node["oneOf"])];
}

function childNodes(node: SchemaNode): SchemaNode[] {
  const items = isNode(node["items"]) ? [node["items"]] : [];
  return [
    ...nodeList(node["properties"]),
    ...items,
    ...branchesOf(node),
    ...nodeList(node["allOf"]),
  ];
}

/** Sets `additionalProperties: false` on every object node, branches included. */
function closeObjects(node: SchemaNode): void {
  if (node["type"] === "object" || isNode(node["properties"])) {
    node["additionalProperties"] = false;
  }
  for (const child of childNodes(node)) closeObjects(child);
}

/** The nodes a settings pointer names; `*` matches array items and union branches fan out. */
/** The direct child a segment names: array items for `*`, else the property of that name. */
function stepInto(node: SchemaNode, segment: string): SchemaNode[] {
  if (segment === "*") return isNode(node["items"]) ? [node["items"]] : [];
  const properties = node["properties"];
  const child = isNode(properties) ? properties[segment] : undefined;
  return isNode(child) ? [child] : [];
}

function nodesAt(node: SchemaNode, segments: readonly string[]): SchemaNode[] {
  const [head, ...rest] = segments;
  if (head === undefined) return [node];
  const viaBranches = branchesOf(node).flatMap((branch) => nodesAt(branch, segments));
  const viaChild = stepInto(node, head).flatMap((child) => nodesAt(child, rest));
  return [...viaChild, ...viaBranches];
}

function applyCap(node: SchemaNode, cap: FieldCap): void {
  if (cap.maxItems !== undefined) node["maxItems"] = cap.maxItems;
  if (cap.maxLength !== undefined) node["maxLength"] = cap.maxLength;
  if (cap.pattern !== undefined) node["pattern"] = cap.pattern;
}

/**
 * The component's JSON schema (draft 2020-12, from zod) with `$schema` dropped, every object
 * closed, and `caps` applied by JSON pointer. Throws for a component without settings.
 */
export function cappedSettingsSchema(
  name: ComponentName,
  caps: Readonly<Record<string, FieldCap>>,
): SchemaNode {
  const zodSchema = componentConfigSchema(name);
  if (zodSchema === undefined) {
    throw new Error(`Component ${name} has no settings schema to propose against`);
  }
  const schema = z.toJSONSchema(zodSchema, { target: "draft-2020-12" }) as SchemaNode;
  delete schema["$schema"];
  closeObjects(schema);
  for (const [pointer, cap] of Object.entries(caps)) {
    const segments = pointer.split("/").filter((segment) => segment !== "");
    for (const node of nodesAt(schema, segments)) applyCap(node, cap);
  }
  return schema;
}

/** The whole answer: capped settings plus the three note lists, nothing else. */
export function envelopeSchema(
  name: ComponentName,
  caps: Readonly<Record<string, FieldCap>>,
): Record<string, unknown> {
  const list = (cap: FieldCap) => ({
    type: "array",
    maxItems: cap.maxItems,
    items: { type: "string", maxLength: cap.maxLength },
  });
  return {
    type: "object",
    properties: {
      settings: cappedSettingsSchema(name, caps),
      observed: list(META_CAPS.observed),
      assumptions: list(META_CAPS.assumptions),
      open_questions: list(META_CAPS.open_questions),
    },
    required: ["settings", "observed", "assumptions", "open_questions"],
    additionalProperties: false,
  };
}
