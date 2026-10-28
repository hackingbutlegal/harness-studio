import { BadRequestError } from "@/lib/api/errors";
import { policyFromConfig, type ModelPolicy } from "@/lib/agent/policy";
import { NAME } from "@/lib/components/model-routing/settings";
import type { GenCtx } from "@/lib/components/types";
import type { TargetConfig } from "@/lib/config/target-config";
import { oneLine } from "@/lib/evidence/record";
import { hasMarkerBlock } from "@/lib/generation/markers";

/** Repo-relative path of the policy mirror. */
export const POLICY_PATH = ".work/model-policy.json";

const MARKER_PATTERN = /<!-- \/?harness-studio/;
const NOTE = "mirror of the app-owned policy; the app enforces its own copy";

/**
 * Renders the policy mirror: the default band and every task type, including the app's own
 * types that `policyFromConfig` adds. Deterministic: it carries no timestamp.
 */
export function policyJson(cfg: TargetConfig): string {
  const policy = policyFromConfig(cfg);
  const mirror = {
    _note: NOTE,
    default: { floor: policy.default.floor, ceiling: policy.default.ceiling },
    tasks: policy.tasks.map((task) => ({
      type: task.type,
      description: task.description,
      patterns: task.patterns,
      floor: task.floor,
      ceiling: task.ceiling,
    })),
  };
  return `${JSON.stringify(mirror, null, 2)}\n`;
}

function cell(text: string): string {
  return oneLine(text).replaceAll("|", "\\|");
}

function tableRows(policy: ModelPolicy): string[] {
  const rows = policy.tasks.map(
    (task) =>
      `| \`${cell(task.type)}\` | ${task.floor} | ${task.ceiling} | ` +
      `${cell(task.patterns.join(", "))} |`,
  );
  const { floor, ceiling } = policy.default;
  return [...rows, `| any other task | ${floor} | ${ceiling} | (default band) |`];
}

/**
 * Builds the Model Routing section for the target's agent instruction file.
 *
 * Returns:
 *   Markdown, deterministic for the target's policy, without the surrounding markers.
 *
 * Throws:
 *   BadRequestError if a config value contains a harness-studio marker.
 */
export function instructionBody(cfg: TargetConfig): string {
  const body = [
    "## Model routing",
    "",
    `Policy mirror: \`${POLICY_PATH}\`. The studio enforces its own copy of this policy, not`,
    "that file. Each task type has a band: a floor (the cheapest acceptable model) and a",
    "ceiling (the most capable allowed).",
    "",
    "| Task type | Floor | Ceiling | Matches |",
    "| --- | --- | --- | --- |",
    ...tableRows(policyFromConfig(cfg)),
    "",
    "### Where the band is enforced",
    "",
    "The band is enforced where the harness chooses a model: the studio's own runs, a",
    "subagent's `model` frontmatter, and `--model` on a single run. Inside one interactive",
    "session it is advisory: nothing stops you from switching models there, so follow it.",
    "",
    "### Rules",
    "",
    "- Start every task at its floor.",
    "- Move up a model only when the floor's output is insufficient, and say why. If Telemetry",
    "  is built, record the reason as a Decision line with `scripts/decision.sh`.",
    "- Never go above the ceiling. If the ceiling's output is still insufficient, stop and",
    "  report that instead of trying a different route.",
  ].join("\n");
  if (MARKER_PATTERN.test(body)) {
    throw new BadRequestError(
      `${NAME}: a value in the config for target "${cfg.id}" contains a harness-studio marker; ` +
        "remove it so the generated marker block stays well-formed",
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

/**
 * Lists what `plan` would write that the repo lacks: the marker block and the policy mirror.
 * A malformed marker block is listed with the reason rather than thrown. Reads files only.
 */
export async function missingParts(ctx: GenCtx): Promise<string[]> {
  const parts: string[] = [];
  const instructionFile = ctx.cfg.agentInstructionFile;
  const problem = markerProblem(await ctx.readFile(instructionFile));
  if (problem !== undefined) parts.push(`${instructionFile} (${problem})`);
  if ((await ctx.readFile(POLICY_PATH)) === null) parts.push(POLICY_PATH);
  return parts;
}
