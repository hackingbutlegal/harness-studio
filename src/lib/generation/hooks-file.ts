/**
 * Claude Code hook settings as data: parse a settings file, merge generated hook entries by
 * identity `(event, matcher, command)`, and validate the hook shape before a run. In `-p`
 * mode an invalid settings file is silently ignored, so validation here turns that silence
 * into a named refusal.
 */
import { z } from "zod";

/** Lifecycle events Claude Code 2.1.x fires; the workshop teaches the first seven. */
export const HOOK_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "Stop",
  "PreCompact",
  "SessionEnd",
  "PostToolUseFailure",
  "PermissionRequest",
  "Notification",
  "StopFailure",
  "SubagentStart",
  "SubagentStop",
  "PostCompact",
  "Setup",
  "TaskCompleted",
  "ConfigChange",
  "InstructionsLoaded",
] as const;

export type HookEvent = (typeof HOOK_EVENTS)[number];

const hookCommandSchema = z
  .object({
    type: z.literal("command"),
    command: z.string().min(1),
    /** Seconds before the hook is killed. */
    timeout: z.number().int().positive().optional(),
    statusMessage: z.string().optional(),
    once: z.boolean().optional(),
  })
  .strict();

const hookEntrySchema = z
  .object({
    matcher: z.string().optional(),
    hooks: z.array(hookCommandSchema).min(1),
  })
  .strict();

/** The `hooks` object of a settings file: event name to its entries. */
export const hooksSchema = z.partialRecord(z.enum(HOOK_EVENTS), z.array(hookEntrySchema));

/** A settings object with an optional, valid `hooks` key; other keys pass through. */
export const settingsWithHooksSchema = z.looseObject({ hooks: hooksSchema.optional() });

export type HookCommand = z.infer<typeof hookCommandSchema>;
export type HookEntry = z.infer<typeof hookEntrySchema>;
export type HooksMap = z.infer<typeof hooksSchema>;
export type SettingsObject = Record<string, unknown>;

/** One hook the studio wants present, identified by event, matcher and command. */
export interface WantedHook {
  event: HookEvent;
  /** Tool-name matcher for tool events; omitted means every tool (or a non-tool event). */
  matcher?: string;
  command: string;
  timeout?: number;
}

/**
 * Parses a settings file's text as a JSON object.
 *
 * Returns:
 *   The object; an empty object for `null` (no file) or empty text.
 *
 * Throws:
 *   Error naming the problem when the text is not JSON or not an object.
 */
export function parseSettings(text: string | null): SettingsObject {
  if (text === null || text.trim() === "") return {};
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new Error("settings file is not valid JSON", { cause: error });
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("settings file must hold a JSON object");
  }
  return raw as SettingsObject;
}

/**
 * Validates the `hooks` key of a settings object.
 *
 * Returns:
 *   `null` when valid (or absent), else a message naming each failing field.
 */
export function hooksProblem(settings: SettingsObject): string | null {
  const parsed = settingsWithHooksSchema.safeParse(settings);
  return parsed.success ? null : z.prettifyError(parsed.error);
}

function sameIdentity(entry: HookEntry, command: HookCommand, wanted: WantedHook): boolean {
  return (entry.matcher ?? "") === (wanted.matcher ?? "") && command.command === wanted.command;
}

/** Reports whether the settings already hold a hook with the wanted identity. */
export function hasHook(settings: SettingsObject, wanted: WantedHook): boolean {
  const parsed = settingsWithHooksSchema.safeParse(settings);
  if (!parsed.success) return false;
  const entries = parsed.data.hooks?.[wanted.event] ?? [];
  return entries.some((entry) => entry.hooks.some((hook) => sameIdentity(entry, hook, wanted)));
}

function toCommand(wanted: WantedHook): HookCommand {
  return {
    type: "command",
    command: wanted.command,
    ...(wanted.timeout === undefined ? {} : { timeout: wanted.timeout }),
  };
}

/**
 * Returns the settings with every wanted hook present, adding only those missing. A hook is
 * matched by `(event, matcher, command)`; the first entry with the same event and matcher
 * receives a missing command, else a new entry is appended. Other keys are untouched, so
 * merging into settings that already hold everything returns an equal object.
 *
 * Throws:
 *   Error when the existing `hooks` key is malformed; the caller reports it, never overwrites.
 */
export function mergeHooks(
  settings: SettingsObject,
  wanted: readonly WantedHook[],
): SettingsObject {
  const problem = hooksProblem(settings);
  if (problem !== null) {
    throw new Error(`existing hooks are malformed, refusing to merge: ${problem}`);
  }
  const hooks: Record<string, HookEntry[]> = structuredClone(
    (settings["hooks"] as HooksMap | undefined) ?? {},
  );
  for (const want of wanted) addWanted(hooks, want);
  return { ...settings, hooks };
}

function addWanted(hooks: Record<string, HookEntry[]>, want: WantedHook): void {
  const entries = (hooks[want.event] ??= []);
  const matcher = want.matcher ?? "";
  const entry = entries.find((e) => (e.matcher ?? "") === matcher);
  if (entry === undefined) {
    entries.push({
      ...(want.matcher === undefined ? {} : { matcher: want.matcher }),
      hooks: [toCommand(want)],
    });
  } else if (!entry.hooks.some((hook) => hook.command === want.command)) {
    entry.hooks.push(toCommand(want));
  }
}

/** Serializes settings the way the studio writes them: two-space JSON with a final newline. */
export function renderSettings(settings: SettingsObject): string {
  return `${JSON.stringify(settings, null, 2)}\n`;
}
