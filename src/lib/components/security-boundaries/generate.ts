import { BadRequestError } from "@/lib/api/errors";
import type { SecurityBoundariesConfig } from "@/lib/components/security-boundaries/config";
import { denyScript } from "@/lib/components/security-boundaries/enforcer";
import { listRules, type ListedRule } from "@/lib/components/security-boundaries/library";
import { buildRules, renderRules } from "@/lib/components/security-boundaries/rules";
import {
  HOOK_COMMAND,
  HOOK_MATCHER,
  NAME,
  RULES_PATH,
  SCRIPT_PATH,
} from "@/lib/components/security-boundaries/settings";
import type { GenCtx } from "@/lib/components/types";
import type { TargetConfig } from "@/lib/config/target-config";
import { oneLine } from "@/lib/evidence/record";
import {
  hasHook,
  mergeHooks,
  parseSettings,
  renderSettings,
  type WantedHook,
} from "@/lib/generation/hooks-file";
import { hasMarkerBlock } from "@/lib/generation/markers";

const MARKER_PATTERN = /<!-- \/?harness-studio/;

/** The hook entry the deny script is registered with. */
export const WANTED_HOOK: WantedHook = {
  event: "PreToolUse",
  matcher: HOOK_MATCHER,
  command: HOOK_COMMAND,
};

/** The two generated files besides the instruction block and the hooks file. */
export function generatedFiles(
  cfg: TargetConfig,
  settings: SecurityBoundariesConfig,
): { path: string; content: string }[] {
  return [
    { path: SCRIPT_PATH, content: denyScript() },
    { path: RULES_PATH, content: renderRules(buildRules(cfg, settings)) },
  ];
}

/**
 * Returns the hooks file text with the deny hook merged in, other keys untouched.
 *
 * Throws:
 *   BadRequestError naming the file when it is not valid JSON or its hooks are malformed.
 */
export function hooksFileAfter(cfg: TargetConfig, before: string | null): string {
  try {
    return renderSettings(mergeHooks(parseSettings(before), [WANTED_HOOK]));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new BadRequestError(
      `${NAME}: cannot add the deny hook to ${cfg.hooksFile}: ${message}; fix the file by hand`,
    );
  }
}

function listLine(items: readonly string[], none: string): string {
  return items.length === 0 ? none : items.map((item) => `\`${item}\``).join(", ");
}

function bullets(heading: string, items: readonly string[]): string[] {
  return [`- ${heading}:`, ...items.map((item) => `  - ${oneLine(item)}`)];
}

function scopeSection(settings: SecurityBoundariesConfig): string[] {
  const { scope } = settings;
  return [
    "### Scope",
    "",
    `- in-scope hosts: ${listLine(scope.inScopeHosts, "none (every host is out of scope)")}`,
    `- in-scope paths: ${listLine(scope.inScopePaths, "none")}`,
    ...bullets(
      "out of scope",
      scope.outOfScope.length === 0 ? ["(nothing listed)"] : scope.outOfScope,
    ),
    ...bullets("stop and report when", scope.stopConditions),
  ];
}

function tierSection(): string[] {
  return [
    "### Tiers",
    "",
    `- \`hook\`: enforced. The deny hook \`${SCRIPT_PATH}\` blocks the tool call and names the`,
    "  rule in the reason (`denied by rules of engagement: <rule id>: <reason>`).",
    "- `isolation`: enforced by the environment, not by this file. The hook is defense in",
    "  depth: it misses a script that makes its own requests and anything over MCP.",
    "- `advisory`: written here and unproven. Nothing detects a breach; network isolation",
    "  limits what a breach can reach.",
  ];
}

function ruleLine(rule: ListedRule): string {
  return `- [${rule.tier}] ${rule.id}: ${oneLine(rule.text)}`;
}

function protectionLine(rules: readonly ListedRule[]): string {
  const enforced = rules.some((rule) => rule.id === "no-settings-write");
  return enforced
    ? "Enforced by `no-settings-write`."
    : "Not enforced: `no-settings-write` is not in this rule set.";
}

/**
 * Builds the Security Boundaries section for the target's agent instruction file.
 *
 * Returns:
 *   Markdown, deterministic for the given settings, without the surrounding markers.
 *
 * Throws:
 *   BadRequestError if a scope entry or custom rule contains a harness-studio marker.
 */
export function instructionBody(cfg: TargetConfig, settings: SecurityBoundariesConfig): string {
  const rules = listRules(settings);
  const body = [
    "## Rules of engagement",
    "",
    "Review this checklist before the work starts. It is generated from the app-owned config;",
    "change the config, not this block.",
    "",
    ...scopeSection(settings),
    "",
    ...tierSection(),
    "",
    "### Rules",
    "",
    ...rules.map(ruleLine),
    "",
    "### Changing these rules",
    "",
    `The agent may not modify the hooks file (\`${cfg.hooksFile}\`) or the scripts under`,
    `\`scripts/hooks/\`. ${protectionLine(rules)}`,
  ].join("\n");
  if (MARKER_PATTERN.test(body)) {
    throw new BadRequestError(
      `${NAME}: the config for target "${cfg.id}" contains a harness-studio marker; remove it ` +
        "so the generated marker block stays well-formed",
    );
  }
  return body;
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

function hooksFileProblem(text: string | null): string | undefined {
  if (text === null) return undefined;
  try {
    return hasHook(parseSettings(text), WANTED_HOOK) ? undefined : "no deny hook registered";
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * Lists what `plan` would write that the repo lacks: the marker block, the script, the rules
 * file and the registered hook. A malformed marker block or hooks file is listed with the
 * reason rather than thrown. Reads files only; never runs a process.
 */
export async function missingParts(ctx: GenCtx): Promise<string[]> {
  const { agentInstructionFile, hooksFile } = ctx.cfg;
  const parts: string[] = [];
  const problem = markerProblem(await ctx.readFile(agentInstructionFile));
  if (problem !== undefined) parts.push(`${agentInstructionFile} (${problem})`);
  for (const path of [SCRIPT_PATH, RULES_PATH]) {
    if ((await ctx.readFile(path)) === null) parts.push(path);
  }
  const hooksText = await ctx.readFile(hooksFile);
  if (hooksText === null) parts.push(hooksFile);
  else {
    const hooksProblem = hooksFileProblem(hooksText);
    if (hooksProblem !== undefined) parts.push(`${hooksFile} (${hooksProblem})`);
  }
  return parts;
}
