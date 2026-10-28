import type { ComponentsConfig, TargetConfig } from "@/lib/config/target-config";
import { unwrapEnvelope, type EnvelopeNotes } from "@/lib/settings-proposal/envelope";

/** Local Validation's settings are the readiness probes; other components keep theirs here. */
const READINESS_COMPONENT = "local-validation";

type ComponentKey = keyof ComponentsConfig;

/** Returns the settings slice a component's Generate tab edits, or undefined when unset. */
export function settingsOf(config: TargetConfig, name: string): unknown {
  if (name === READINESS_COMPONENT) return config.readiness;
  return config.components?.[name as ComponentKey];
}

/**
 * Returns a copy of `config` with one component's settings replaced; `undefined` removes a
 * component's entry (Local Validation's readiness becomes an empty list).
 */
export function withSettings(
  config: TargetConfig,
  name: string,
  value: unknown,
): Record<string, unknown> {
  if (name === READINESS_COMPONENT) return { ...config, readiness: value ?? [] };
  const components: Record<string, unknown> = { ...config.components };
  if (value === undefined) delete components[name];
  else components[name] = value;
  const { components: _old, ...rest } = config;
  return Object.keys(components).length === 0 ? rest : { ...rest, components };
}

/** Classifies a unified-diff line for display. */
export function diffLineKind(line: string): "add" | "del" | "meta" | "context" {
  if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("@@")) return "meta";
  if (line.startsWith("Index:") || line.startsWith("====")) return "meta";
  if (line.startsWith("+")) return "add";
  if (line.startsWith("-")) return "del";
  return "context";
}

/** Shortens an ISO timestamp to `YYYY-MM-DD HH:MM UTC`; other text is returned unchanged. */
export function shortTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/** True when a component has settings saved; an empty readiness list counts as none. */
export function hasSavedSettings(saved: unknown): boolean {
  return !(saved === undefined || (Array.isArray(saved) && saved.length === 0));
}

/**
 * Text for the settings editor: the saved settings, or the example when none are saved. Local
 * Validation counts an empty readiness list as nothing saved.
 */
export function editorText(saved: unknown, example: unknown): string {
  const shown = hasSavedSettings(saved) ? saved : example;
  return shown === undefined ? "" : JSON.stringify(shown, null, 2);
}

/** True when the editor starts from the example because nothing is saved yet. */
export function startsFromExample(saved: unknown, example: unknown): boolean {
  return example !== undefined && editorText(saved, example) === editorText(undefined, example);
}

export type ParsedSettings = { ok: true; value: unknown } | { ok: false; message: string };

/** 1-based line and column of a character offset in `text`. */
function lineAndColumn(text: string, offset: number): { line: number; column: number } {
  const before = text.slice(0, offset).split("\n");
  return { line: before.length, column: (before.at(-1) ?? "").length + 1 };
}

/**
 * Parses the editor text. Blank text is "no settings" (`value` undefined). A parse failure
 * carries the parser's message and, when it reports a position, the line and column.
 */
export function parseSettingsText(text: string): ParsedSettings {
  if (text.trim() === "") return { ok: true, value: undefined };
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const offset = /position (\d+)/.exec(reason)?.[1];
    if (offset === undefined) return { ok: false, message: `Not valid JSON: ${reason}` };
    const { line, column } = lineAndColumn(text, Number(offset));
    return { ok: false, message: `Not valid JSON at line ${line}, column ${column}: ${reason}` };
  }
}

export type PastedSettings =
  | { ok: true; value: unknown; notes: EnvelopeNotes | null }
  | { ok: false; message: string };

const FENCE = /^\s*```[a-z]*\s*\n([\s\S]*?)\n\s*```\s*$/;

/**
 * Parses text pasted into the settings editor: a whole Claude reply with its ```json fence,
 * the envelope `{settings, observed, assumptions, open_questions}`, or bare settings. The
 * envelope's lists come back as `notes` for display; `value` is always the bare settings.
 */
export function parsePastedSettings(text: string): PastedSettings {
  const unfenced = FENCE.exec(text)?.[1] ?? text;
  const parsed = parseSettingsText(unfenced);
  if (!parsed.ok) return parsed;
  const { settings, notes } = unwrapEnvelope(parsed.value);
  return { ok: true, value: settings, notes };
}
