/** Where a proposed value came from. Defined here until the shared type lands. */
export type ProposalSource = "detected" | "default";

export type FieldKind =
  | "text"
  | "select"
  | "checkbox"
  | "number"
  | "lines"
  | "table"
  | "object"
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

/**
 * The form control that edits a JSON Schema node. Unions, tuples and anything else the form
 * cannot lay out return `json`, which is edited as text.
 */
export function fieldKind(schema: JsonSchema): FieldKind {
  if (Array.isArray(schema["enum"])) return "select";
  const type = schema["type"];
  if (type === "array") return arrayKind(schema);
  if (type === "object") return asSchema(schema["properties"]) === undefined ? "json" : "object";
  return (typeof type === "string" ? SCALAR_KINDS[type] : undefined) ?? "json";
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

/** Maps zod issues to messages keyed by JSON pointer; the first message per pointer wins. */
export function fieldErrors(
  issues: readonly { path: readonly (string | number)[]; message: string }[],
): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const issue of issues) {
    const pointer = issue.path.map((part) => `/${escapeSegment(part)}`).join("");
    if (!(pointer in errors)) errors[pointer] = issue.message;
  }
  return errors;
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
