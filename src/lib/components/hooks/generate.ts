import { BadRequestError } from "@/lib/api/errors";
import { hookScript, scriptPath, wantedHook } from "@/lib/components/hooks/script";
import { NAME, readSettings, type Settings } from "@/lib/components/hooks/settings";
import type { GenCtx } from "@/lib/components/types";
import type { TargetConfig } from "@/lib/config/target-config";
import type { FileChange } from "@/lib/generation/diff";
import {
  hasHook,
  hooksProblem,
  mergeHooks,
  parseSettings,
  renderSettings,
  type SettingsObject,
} from "@/lib/generation/hooks-file";
import { hasMarkerBlock, upsertMarkerBlock } from "@/lib/generation/markers";
import { notConfigured } from "@/lib/components/not-configured";

const MARKER_PATTERN = /<!-- \/?harness-studio/;

/** The existing hooks file as data, or the named reason it cannot be used. */
export type HooksFile = { settings: SettingsObject } | { problem: string };

/** Parses the hooks file's text; a malformed file is a problem to report, never overwrite. */
export function readHooksFile(text: string | null): HooksFile {
  let settings: SettingsObject;
  try {
    settings = parseSettings(text);
  } catch (error) {
    return { problem: error instanceof Error ? error.message : String(error) };
  }
  const problem = hooksProblem(settings);
  return problem === null ? { settings } : { problem: `invalid hooks key: ${problem}` };
}

function jobSection(settings: Settings): string[] {
  switch (settings.job) {
    case "control":
      return [
        "Job: control. A rule in this file is advice the agent can miss; a hook that denies a",
        "command is enforced every time. This hook denies the Bash commands that match a pattern.",
        "",
        "- event: `PreToolUse`, matcher: `Bash`",
        `- script: \`bash ${scriptPath("control")}\``,
        "- it tests each Bash command against these regular expressions:",
        ...settings.denyPatterns.map((pattern) => `  - ${JSON.stringify(pattern)}`),
        "- on a match it prints the pattern on stderr and exits 2, which denies the command; it",
        "  exits 0 otherwise, and exits 2 when it cannot read the call, because a control that",
        "  cannot evaluate must not allow",
      ];
    case "enrich":
      return [
        "Job: enrich. What the agent should know at the start is better loaded than hoped for;",
        "this hook adds a file to the context of every session.",
        "",
        "- event: `SessionStart`, no matcher",
        `- script: \`bash ${scriptPath("enrich")}\``,
        `- it prints \`harness-studio context: ${settings.contextFile}\` and then the file`,
        "- when the file is missing or a symlink it says so and exits 0, so a session always starts",
      ];
    case "observe":
      return [
        "Job: observe. A record kept by a hook does not depend on the agent remembering to write",
        "it; this hook appends one line per completed tool call.",
        "",
        "- event: `PostToolUse`, no matcher (every tool)",
        `- script: \`bash ${scriptPath("observe")}\``,
        `- it appends a JSON line to \`${settings.logFile}\` with ts, event, tool_name,`,
        "  tool_use_id, cwd and duration_ms",
        "- it refuses to write through a symlink and never blocks: a failure is a note on stderr",
        "  and exit 0",
      ];
    case "handoff":
      return [
        'Job: handoff. "Write a handoff before you stop" is advice the agent can skip; this hook',
        "holds the session open until the handoff for it exists.",
        "",
        "- event: `Stop`, no matcher",
        `- script: \`bash ${scriptPath("handoff")}\``,
        `- when you try to end a turn and \`${settings.handoffDir}/<session_id>.md\` is missing or`,
        "  empty, the hook exits 2 with that path and the sections to write: `# Session handoff`,",
        "  `## Done`, `## Verification evidence`, `## Open questions`, `## Next step`; write the",
        "  file, then end again",
        "- the second stop of a turn is always allowed (`stop_hook_active`), so a session can end",
        "  even if the hook is ignored; the live check reports that as failed",
        `- before starting, read the newest file under \`${settings.handoffDir}/\`: it is the previous`,
        "  session's handoff, and its Next step is where to begin",
      ];
  }
}

function proofOf(settings: Settings): string {
  switch (settings.job) {
    case "control":
      return (
        `asks Claude to run \`${settings.probeCommand}\` and proves that the PreToolUse hook ` +
        "exited 2 and that the tool result was an error"
      );
    case "enrich":
      return (
        "starts a session with this hook and proves that the hook printed the file and that " +
        "the agent can repeat a line from it"
      );
    case "observe":
      return (
        "asks Claude to run one command and proves that the PostToolUse hook ran and that " +
        "the log gained a line with that call's tool_use_id"
      );
    case "handoff":
      return (
        "starts a one-turn session with this hook and proves that the Stop hook exited 2 while " +
        `\`${settings.handoffDir}/<session_id>.md\` was missing, that the agent then wrote it, ` +
        "and that the next stop was allowed"
      );
  }
}

function checkSection(settings: Settings): string[] {
  return [
    "### What the live check proves",
    "",
    `The studio ${proofOf(settings)}. It runs the generated script exactly as written and`,
    "refuses to run one that differs from what was generated. It does not prove that other",
    "matchers, other inputs or concurrent calls behave the same.",
    "",
    "Instructions describe behavior; the hook enforces or records it deterministically.",
  ];
}

/**
 * Builds the Hooks section for the target's agent instruction file.
 *
 * Returns:
 *   Markdown, deterministic for the given settings, without the surrounding markers.
 *
 * Throws:
 *   BadRequestError if a configured value contains a harness-studio marker.
 */
export function instructionBody(cfg: TargetConfig, settings: Settings): string {
  const body = ["## Hooks", "", ...jobSection(settings), "", ...checkSection(settings)].join("\n");
  if (MARKER_PATTERN.test(body)) {
    throw new BadRequestError(
      `${NAME}: the config for target "${cfg.id}" contains a harness-studio marker; remove ` +
        "it so the generated marker block stays well-formed",
    );
  }
  return body;
}

/**
 * Plans the hooks file: the existing content with the job's hook merged in.
 *
 * Throws:
 *   BadRequestError when the existing file is malformed; it is never overwritten.
 */
export function hooksFileChange(
  cfg: TargetConfig,
  before: string | null,
  settings: Settings,
): FileChange {
  const file = readHooksFile(before);
  if ("problem" in file) {
    throw new BadRequestError(
      `${NAME}: ${cfg.hooksFile} is not usable (${file.problem}); fix it by hand, the studio ` +
        "does not overwrite a file it cannot merge into",
    );
  }
  const wanted = wantedHook(settings);
  if (before !== null && hasHook(file.settings, wanted)) {
    return { path: cfg.hooksFile, before, after: before };
  }
  const after = renderSettings(mergeHooks(file.settings, [wanted]));
  return { path: cfg.hooksFile, before, after };
}

/** The three changes `plan` proposes. */
export function plannedChanges(
  cfg: TargetConfig,
  settings: Settings,
  before: { instruction: string | null; script: string | null; hooksFile: string | null },
): FileChange[] {
  const path = scriptPath(settings.job);
  return [
    {
      path: cfg.agentInstructionFile,
      before: before.instruction,
      after: upsertMarkerBlock(before.instruction ?? "", NAME, instructionBody(cfg, settings)),
    },
    { path, before: before.script, after: hookScript(settings) },
    hooksFileChange(cfg, before.hooksFile, settings),
  ];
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
  cfg: TargetConfig,
  settings: Settings,
  text: string | null,
): string | undefined {
  const file = readHooksFile(text);
  if ("problem" in file) {
    return `${cfg.hooksFile} (not usable: ${file.problem}; fix it by hand, it is not overwritten)`;
  }
  if (hasHook(file.settings, wantedHook(settings))) return undefined;
  const hook = wantedHook(settings);
  return `${cfg.hooksFile} (no ${hook.event} hook running \`${hook.command}\`)`;
}

/**
 * Lists what `plan` would write that the repo lacks, read from disk. A missing config is
 * listed alone. A malformed marker block or hooks file is listed with the reason. Reads
 * files only; never runs a process.
 */
export async function missingParts(ctx: GenCtx): Promise<string[]> {
  const settings = readSettings(ctx.cfg);
  if (settings === undefined) {
    return [notConfigured(NAME)];
  }
  const parts: string[] = [];
  const instructionFile = ctx.cfg.agentInstructionFile;
  const marker = markerProblem(await ctx.readFile(instructionFile));
  if (marker !== undefined) parts.push(`${instructionFile} (${marker})`);
  const script = scriptPath(settings.job);
  if ((await ctx.readFile(script)) === null) parts.push(script);
  const hooks = hooksFileProblem(ctx.cfg, settings, await ctx.readFile(ctx.cfg.hooksFile));
  if (hooks !== undefined) parts.push(hooks);
  return parts;
}
