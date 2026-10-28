import type { Proposal } from "@/lib/components/types";

/** Escapes one key for use as a JSON pointer segment (RFC 6901). */
export function pointerSegment(key: string | number): string {
  return String(key).replaceAll("~", "~0").replaceAll("/", "~1");
}

/** Lists the JSON pointer of every leaf (non-object, non-array value) in `value`. */
export function leafPointers(value: unknown, prefix = ""): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => leafPointers(item, `${prefix}/${index}`));
  }
  if (typeof value === "object" && value !== null) {
    return Object.entries(value).flatMap(([key, item]) =>
      leafPointers(item, `${prefix}/${pointerSegment(key)}`),
    );
  }
  return [prefix];
}

/** Wraps settings as a proposal whose every leaf comes from the app's defaults. */
export function allDefault(settings: unknown): Proposal {
  if (settings === undefined) return { settings, sources: {} };
  const sources: Proposal["sources"] = {};
  for (const pointer of leafPointers(settings)) sources[pointer] = "default";
  return { settings, sources };
}
