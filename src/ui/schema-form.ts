import type { ProposalSource } from "@/lib/components/types";

export type FieldKind =
  | "text"
  | "select"
  | "checkbox"
  | "number"
  | "lines"
  | "table"
  | "object"
  | "variants"
  | "json";

export type JsonSchema = Record<string, unknown>;

function asSchema(value: unknown): JsonSchema | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonSchema)
    : undefined;
}

function arrayKind(schema: JsonSchema): FieldKind {
  const items = asSchema(schema["items"]);
  if (items?.["type"] === "string" && !Array.isArray(items["enum"])) return "lines";
  if (items?.["type"] === "object" && asSchema(items["properties"]) !== undefined) return "table";
  return "json";
}

const SCALAR_KINDS: Record<string, FieldKind> = {
  string: "text",
  boolean: "checkbox",
  number: "number",
  integer: "number",
};

function typedKind(schema: JsonSchema): FieldKind {
  const type = schema["type"];
  if (type === "array") return arrayKind(schema);
  if (type === "object") return asSchema(schema["properties"]) === undefined ? "json" : "object";
  return (typeof type === "string" ? SCALAR_KINDS[type] : undefined) ?? "json";
}

/**
 * The form control that edits a JSON Schema node. Unions, tuples and anything else the form
 * cannot lay out return `json`, which is edited as text.
 */
export function fieldKind(schema: JsonSchema): FieldKind {
  if (Array.isArray(schema["enum"])) return "select";
  if (Array.isArray(schema["oneOf"]) || Array.isArray(schema["anyOf"])) {
    return variantsOf(schema) === undefined ? "json" : "variants";
  }
  return typedKind(schema);
}

export type Variants = {
  /**
   * The property whose constant value names the branch, such as `job`. Empty when the branches
   * share no constant and are told apart by their first required property.
   */
  key: string;
  options: string[];
  /** Each branch's object schema, by its constant. */
  branches: Record<string, JsonSchema>;
};

function constOf(branch: JsonSchema, key: string): string | undefined {
  const value = asSchema(asSchema(branch["properties"])?.[key])?.["const"];
  return typeof value === "string" ? value : undefined;
}

function objectBranches(schema: JsonSchema): JsonSchema[] | undefined {
  const union = schema["oneOf"] ?? schema["anyOf"];
  const raw: unknown[] = Array.isArray(union) ? union : [];
  const branches: JsonSchema[] = [];
  for (const branch of raw) {
    const found = asSchema(branch);
    if (found !== undefined) branches.push(found);
  }
  return branches.length === raw.length ? branches : undefined;
}

function variantsFor(key: string, branches: JsonSchema[]): Variants | undefined {
  const options: string[] = [];
  const byOption: Record<string, JsonSchema> = {};
  for (const branch of branches) {
    const option = constOf(branch, key);
    if (option === undefined) return undefined;
    options.push(option);
    byOption[option] = branch;
  }
  return { key, options, branches: byOption };
}

function firstRequired(branch: JsonSchema): string | undefined {
  const required = branch["required"];
  const first: unknown = Array.isArray(required) ? required[0] : undefined;
  return typeof first === "string" ? first : undefined;
}

function variantsByShape(branches: JsonSchema[]): Variants | undefined {
  const options: string[] = [];
  const byOption: Record<string, JsonSchema> = {};
  for (const branch of branches) {
    const option = firstRequired(branch);
    if (option === undefined || option in byOption) return undefined;
    options.push(option);
    byOption[option] = branch;
  }
  return { key: "", options, branches: byOption };
}

/**
 * Reads a `oneOf` or `anyOf` of objects. Branches that share one property holding a string
 * constant (a zod discriminated union) are named by that constant. Other object branches are
 * named by their first required property, such as `command` or `url`. Returns undefined for
 * any other union.
 */
export function variantsOf(schema: JsonSchema): Variants | undefined {
  const branches = objectBranches(schema);
  const first = branches?.[0];
  if (branches === undefined || first === undefined) return undefined;
  for (const key of Object.keys(asSchema(first["properties"]) ?? {})) {
    const found = variantsFor(key, branches);
    if (found !== undefined) return found;
  }
  return variantsByShape(branches);
}

/** The option whose branch the value is: its constant, or the branch's first required property. */
export function chosenOption(variants: Variants, value: unknown): string | undefined {
  const record = asSchema(value);
  if (record === undefined) return undefined;
  if (variants.key !== "") {
    const chosen = record[variants.key];
    return typeof chosen === "string" ? chosen : undefined;
  }
  return variants.options.find((option) => option in record);
}

/**
 * The value after choosing an option: an empty row of that branch, with the constant set or,
 * for branches told apart by shape, the properties both branches share carried over.
 */
export function chooseVariant(variants: Variants, option: string, current: unknown): unknown {
  const branch = variants.branches[option];
  const row = branch === undefined ? {} : emptyRow(branch);
  if (variants.key !== "") return { ...row, [variants.key]: option };
  const previous = asSchema(current) ?? {};
  const shared = asSchema(branch?.["properties"]) ?? {};
  const kept: Record<string, unknown> = {};
  for (const name of Object.keys(previous)) {
    if (name in shared) kept[name] = previous[name];
  }
  return { ...row, ...kept };
}

/** Splits text on newlines, trims each line and drops empty ones. */
export function linesToArray(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

/** Joins items one per line. */
export function arrayToLines(items: readonly string[]): string {
  return items.join("\n");
}

function segments(pointer: string): string[] {
  if (pointer === "") return [];
  return pointer
    .slice(1)
    .split("/")
    .map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"));
}

function escapeSegment(part: string | number): string {
  return String(part).replaceAll("~", "~0").replaceAll("/", "~1");
}

function child(value: unknown, key: string): unknown {
  if (Array.isArray(value)) return value[Number(key)];
  const record = asSchema(value);
  return record === undefined ? undefined : record[key];
}

/** Reads the value at a JSON pointer such as `/commands/1/name`; undefined when absent. */
export function getAt(value: unknown, pointer: string): unknown {
  let current = value;
  for (const key of segments(pointer)) {
    current = child(current, key);
    if (current === undefined) return undefined;
  }
  return current;
}

function setSegments(value: unknown, keys: readonly string[], next: unknown): unknown {
  const [key, ...rest] = keys;
  if (key === undefined) return next;
  const inner = setSegments(child(value, key), rest, next);
  if (Array.isArray(value) || (value === undefined && /^\d+$/.test(key))) {
    const copy: unknown[] = Array.isArray(value) ? [...value] : [];
    copy[Number(key)] = inner;
    return copy;
  }
  return { ...asSchema(value), [key]: inner };
}

/** Returns a copy of `value` with `next` at the pointer; containers along the path are copied. */
export function setAt(value: unknown, pointer: string, next: unknown): unknown {
  return setSegments(value, segments(pointer), next);
}

function emptyValue(schema: JsonSchema): unknown {
  if (Array.isArray(schema["enum"])) return schema["enum"][0];
  switch (schema["type"]) {
    case "string":
      return "";
    case "boolean":
      return false;
    case "number":
    case "integer":
      return 0;
    case "array":
      return [];
    default:
      return {};
  }
}

/** A new table row with every required property set to an empty value of its type. */
export function emptyRow(schema: JsonSchema): Record<string, unknown> {
  const properties = asSchema(schema["properties"]) ?? {};
  const required = Array.isArray(schema["required"]) ? (schema["required"] as string[]) : [];
  const row: Record<string, unknown> = {};
  for (const name of required) {
    row[name] = emptyValue(asSchema(properties[name]) ?? {});
  }
  return row;
}

/**
 * Keeps one stable key per table row. Existing keys stay; when the count differs (rows changed
 * from outside) the list is cut or extended with fresh keys.
 */
export function rowKeys(prev: readonly number[], count: number, next: () => number): number[] {
  const keys = prev.slice(0, count);
  while (keys.length < count) keys.push(next());
  return keys;
}

/** The source of the value at a pointer: the exact entry, else the nearest ancestor's. */
export function sourceTag(
  sources: Record<string, ProposalSource>,
  pointer: string,
): ProposalSource | undefined {
  let current = pointer;
  for (;;) {
    const found = sources[current];
    if (found !== undefined) return found;
    const cut = current.lastIndexOf("/");
    if (cut < 0) return undefined;
    current = current.slice(0, cut);
  }
}

function zodPathToPointer(path: string, prefix: string): string | undefined {
  if (path !== prefix && !path.startsWith(`${prefix}.`) && !path.startsWith(`${prefix}[`)) {
    return undefined;
  }
  const parts = path
    .slice(prefix.length)
    .split(/[.[\]]/)
    .filter((part) => part !== "");
  return parts.map((part) => `/${escapeSegment(part)}`).join("");
}

function issuePointer(line: string, prefix: string): string | undefined {
  const path = /→ at (.+)$/.exec(line)?.[1];
  return path === undefined ? undefined : zodPathToPointer(path.trim(), prefix);
}

/**
 * Reads the field errors out of a prettified zod message (`✖ text` followed by `→ at a[1].b`)
 * for one component. Paths outside that component's settings are ignored, so the result is
 * empty when the message names no path in the form.
 */
export function messageErrors(message: string, component: string): Record<string, string> {
  const prefix = component === "local-validation" ? "readiness" : `components.${component}`;
  const errors: Record<string, string> = {};
  let text = "";
  for (const line of message.split("\n")) {
    text = /✖\s*(.*)$/.exec(line)?.[1] ?? text;
    const pointer = issuePointer(line, prefix);
    if (pointer !== undefined && !(pointer in errors)) errors[pointer] = text;
  }
  return errors;
}
