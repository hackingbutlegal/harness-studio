/**
 * The envelope a Claude run (or a pasted reply) returns around proposed settings. Shared by
 * the server and the browser, so it imports nothing from node.
 */

export const ENVELOPE_KEYS = ["settings", "observed", "assumptions", "open_questions"] as const;

export type EnvelopeNotes = {
  observed: string[];
  assumptions: string[];
  open_questions: string[];
};

export type Envelope = { settings: unknown } & EnvelopeNotes;

export type ParsedEnvelope = { ok: true; envelope: Envelope } | { ok: false; reason: string };

const ENVELOPE_KEY_SET: ReadonlySet<string> = new Set(ENVELOPE_KEYS);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

/**
 * Reports whether `value` is an envelope: an object that has `settings` and no key outside
 * the four envelope keys. No component's settings object has a `settings` key and Local
 * Validation's settings are an array, so bare settings are never mistaken for an envelope.
 */
export function isEnvelope(value: unknown): value is { settings: unknown } {
  if (!isPlainObject(value) || !Object.hasOwn(value, "settings")) return false;
  return Object.keys(value).every((key) => ENVELOPE_KEY_SET.has(key));
}

/**
 * Reads an envelope leniently: the three lists default to empty and non-string items are
 * dropped, because they are shown as text, never interpreted. Only a missing `settings`
 * key or a non-object value is refused.
 */
export function parseEnvelope(output: unknown): ParsedEnvelope {
  if (!isPlainObject(output)) {
    return { ok: false, reason: "the answer is not a JSON object" };
  }
  if (!Object.hasOwn(output, "settings")) {
    return { ok: false, reason: 'the answer has no "settings" key' };
  }
  return {
    ok: true,
    envelope: {
      settings: output["settings"],
      observed: stringList(output["observed"]),
      assumptions: stringList(output["assumptions"]),
      open_questions: stringList(output["open_questions"]),
    },
  };
}

/** Splits a pasted value into settings plus notes; bare settings pass through with no notes. */
export function unwrapEnvelope(value: unknown): { settings: unknown; notes: EnvelopeNotes | null } {
  if (!isEnvelope(value)) return { settings: value, notes: null };
  const parsed = parseEnvelope(value);
  if (!parsed.ok) return { settings: value, notes: null };
  const { settings, ...notes } = parsed.envelope;
  return { settings, notes };
}

/**
 * Finds the one JSON object in a reply: inside a ```json fence when there is one, else the
 * whole text, else the span from the first `{` to the last `}`. Returns undefined when
 * nothing parses.
 */
export function extractJsonBlock(text: string): unknown {
  const fenced = /```(?:json)?\s*\n([\s\S]*?)\n\s*```/.exec(text);
  const candidates = [fenced?.[1], text.trim()];
  const first = text.indexOf("{");
  const last = text.lastIndexOf("}");
  if (first !== -1 && last > first) candidates.push(text.slice(first, last + 1));
  for (const candidate of candidates) {
    if (candidate === undefined || candidate === "") continue;
    try {
      return JSON.parse(candidate) as unknown;
    } catch {
      continue;
    }
  }
  return undefined;
}
