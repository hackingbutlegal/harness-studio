import { BadRequestError } from "@/lib/api/errors";
import { DEFAULT_EVENTS } from "@/lib/components/telemetry/config";
import {
  DECISION_SCRIPT,
  HOOK_COMMAND,
  LEDGER_PATH,
  LEDGER_SCRIPT,
  SCHEMA_PATH,
} from "@/lib/components/telemetry/script";
import { NAME, readSettings, type Settings } from "@/lib/components/telemetry/settings";
import type { GenCtx } from "@/lib/components/types";
import {
  hasHook,
  hooksProblem,
  mergeHooks,
  parseSettings,
  renderSettings,
  type HookEvent,
  type SettingsObject,
  type WantedHook,
} from "@/lib/generation/hooks-file";
import { hasMarkerBlock } from "@/lib/generation/markers";

const TOOL_EVENTS: readonly HookEvent[] = [
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "PermissionRequest",
];

/** One hook per configured event; tool events use an empty matcher, which means every tool. */
export function wantedHooks(events: readonly HookEvent[]): WantedHook[] {
  return events.map((event) => ({
    event,
    ...(TOOL_EVENTS.includes(event) ? { matcher: "" } : {}),
    command: HOOK_COMMAND,
  }));
}

function eventsLine(settings: Settings): string {
  const isDefault =
    settings.events.length === DEFAULT_EVENTS.length &&
    DEFAULT_EVENTS.every((event, i) => settings.events[i] === event);
  return `${settings.events.join(", ")}${isDefault ? "" : " (set in the studio config)"}`;
}

/**
 * Builds the Telemetry section for the target's agent instruction file.
 *
 * Returns:
 *   Markdown, deterministic for the given settings, without the surrounding markers. It
 *   contains no configured text other than event names and a pattern count.
 */
export function instructionBody(settings: Settings): string {
  const count = settings.redactPatterns.length;
  return [
    "## Telemetry",
    "",
    `The harness records what happens in this repo to \`${LEDGER_PATH}\`, one JSON line per`,
    `event: ${eventsLine(settings)}. A tool line holds the tool name and id, the command,`,
    "path or URL (cut to 500 characters), a short excerpt of the response and the duration.",
    `The line format and the retention decisions are in \`${SCHEMA_PATH}\`.`,
    "",
    "- The harness writes the ledger with hooks, at the point where each event occurs. It is not",
    "  your account of your work. Never write to, edit or delete the ledger yourself.",
    "- Do not read the ledger into your context. It is high volume, and it is read by a person",
    "  when a question needs it. If you must look, take a bounded slice, for example `tail -n 20`.",
    "- When you choose between approaches, record the choice in one line:",
    `  \`bash ${DECISION_SCRIPT} "<what you chose>" "<why>"\`. No output means it was recorded;`,
    "  a `telemetry:` note on stderr means it was not.",
    "- Matches of `Authorization:` and `Cookie:` header values, `Bearer` tokens, `password=`",
    `  values, the environment variables named in \`HARNESS_REDACT_ENV\` and ${count} configured`,
    "  pattern(s) are replaced with `[redacted]` before a line is written. Redaction is",
    "  pattern-based: treat the ledger as sensitive regardless, and never paste or commit it.",
  ].join("\n");
}

function parseHooksFile(text: string | null): SettingsObject | string {
  try {
    const parsed = parseSettings(text);
    const problem = hooksProblem(parsed);
    return problem === null ? parsed : `existing hooks are malformed: ${problem}`;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * Computes the hooks file after merging the wanted hooks.
 *
 * Returns:
 *   The unchanged text when every wanted hook is present (formatting is left alone), else
 *   the merged settings rendered as two-space JSON.
 *
 * Throws:
 *   BadRequestError naming the file when it is not JSON, not an object or has malformed
 *   hooks; the file is never overwritten.
 */
export function mergedHooksFile(
  path: string,
  before: string | null,
  wanted: readonly WantedHook[],
): string {
  const parsed = parseHooksFile(before);
  if (typeof parsed === "string") {
    throw new BadRequestError(
      `${NAME}: ${path}: ${parsed}; fix the file by hand, it was not changed`,
    );
  }
  if (before !== null && wanted.every((want) => hasHook(parsed, want))) return before;
  return renderSettings(mergeHooks(parsed, wanted));
}

function markerProblem(instruction: string | null): string | undefined {
  try {
    if (instruction !== null && hasMarkerBlock(instruction, NAME)) return undefined;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return `${message}; fix the markers by hand`;
  }
  return `no ${NAME} marker block`;
}

function hooksFileProblem(
  path: string,
  text: string | null,
  events: readonly HookEvent[],
): string | undefined {
  if (text === null) return path;
  const parsed = parseHooksFile(text);
  if (typeof parsed === "string") return `${path} (${parsed})`;
  const absent = wantedHooks(events).filter((want) => !hasHook(parsed, want));
  if (absent.length === 0) return undefined;
  return `${path} (no ${HOOK_COMMAND} hook for ${absent.map((want) => want.event).join(", ")})`;
}

/**
 * Lists what `plan` would write that the repo lacks: the marker block, both scripts, the
 * schema file and every wanted hook (the default events when the config has no entry). A malformed marker block or hooks file is listed with
 * the reason rather than thrown. Reads files only; never runs a process.
 */
export async function missingParts(ctx: GenCtx): Promise<string[]> {
  const parts: string[] = [];
  const instructionFile = ctx.cfg.agentInstructionFile;
  const problem = markerProblem(await ctx.readFile(instructionFile));
  if (problem !== undefined) parts.push(`${instructionFile} (${problem})`);
  for (const path of [LEDGER_SCRIPT, DECISION_SCRIPT, SCHEMA_PATH]) {
    if ((await ctx.readFile(path)) === null) parts.push(path);
  }
  const hooksFile = ctx.cfg.hooksFile;
  const events = readSettings(ctx.cfg)?.events ?? DEFAULT_EVENTS;
  const hooks = hooksFileProblem(hooksFile, await ctx.readFile(hooksFile), events);
  if (hooks !== undefined) parts.push(hooks);
  return parts;
}
