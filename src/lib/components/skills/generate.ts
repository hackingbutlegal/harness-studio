import { instructionBody, skillMarkdown, skillPath } from "@/lib/components/skills/skill";
import { NAME, readSettings, requireSettings } from "@/lib/components/skills/settings";
import type { GenCtx } from "@/lib/components/types";
import { planChanges, type GenerationPlan } from "@/lib/generation/apply";
import { hasMarkerBlock, upsertMarkerBlock } from "@/lib/generation/markers";
import { notConfigured } from "@/lib/components/not-configured";

/** Builds the plan: the instruction block and the skill file. Writes nothing. */
export async function buildPlan(ctx: GenCtx): Promise<GenerationPlan> {
  const { cfg, readFile } = ctx;
  const settings = requireSettings(cfg);
  const instructionPath = cfg.agentInstructionFile;
  const instructionBefore = await readFile(instructionPath);
  const skill = skillPath(settings);
  return planChanges([
    {
      path: instructionPath,
      before: instructionBefore,
      after: upsertMarkerBlock(instructionBefore ?? "", NAME, instructionBody(settings)),
    },
    { path: skill, before: await readFile(skill), after: skillMarkdown(settings) },
  ]);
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
 * Lists what `plan` would write that the repo lacks: the config entry, the marker block and
 * the skill file. A malformed marker block is listed with the reason rather than thrown.
 * Reads files only; never runs a process.
 */
export async function missingParts(ctx: GenCtx): Promise<string[]> {
  const settings = readSettings(ctx.cfg);
  if (settings === undefined) {
    return [notConfigured(NAME)];
  }
  const parts: string[] = [];
  const instructionFile = ctx.cfg.agentInstructionFile;
  const problem = markerProblem(await ctx.readFile(instructionFile));
  if (problem !== undefined) parts.push(`${instructionFile} (${problem})`);
  const skill = skillPath(settings);
  if ((await ctx.readFile(skill)) === null) parts.push(skill);
  return parts;
}
