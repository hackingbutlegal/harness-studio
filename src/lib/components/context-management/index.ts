import { decisions, proposeSettings } from "@/lib/components/context-management/guide";
import { propose } from "@/lib/components/context-management/propose";
import { evaluateBuilt, notRunRecord } from "@/lib/components/context-management/evaluate";
import {
  filterFiles,
  instructionBody,
  NAME,
  requireConfig,
} from "@/lib/components/context-management/generate";
import type { Component, EvalCtx, GenCtx } from "@/lib/components/types";
import type { ResultRecord } from "@/lib/evidence/record";
import { planChanges, type GenerationPlan } from "@/lib/generation/apply";
import type { FileChange } from "@/lib/generation/diff";
import { hasMarkerBlock, upsertMarkerBlock } from "@/lib/generation/markers";
import { notConfigured } from "@/lib/components/not-configured";

const NOT_CONFIGURED = notConfigured(NAME);

async function plan(ctx: GenCtx): Promise<GenerationPlan> {
  const { cfg, readFile } = ctx;
  const config = requireConfig(cfg);
  const instructionPath = cfg.agentInstructionFile;
  const instructionBefore = await readFile(instructionPath);
  const changes: FileChange[] = [
    {
      path: instructionPath,
      before: instructionBefore,
      after: upsertMarkerBlock(instructionBefore ?? "", NAME, instructionBody(config)),
    },
  ];
  for (const file of config.filters.flatMap((filter) => filterFiles(cfg.repoPath, filter))) {
    changes.push({ path: file.path, before: await readFile(file.path), after: file.content });
  }
  return planChanges(changes);
}

function markerProblem(content: string | null): string | null {
  if (content === null) {
    return `no ${NAME} marker block`;
  }
  try {
    return hasMarkerBlock(content, NAME) ? null : `no ${NAME} marker block`;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** Lists what `plan` would write that the repo lacks: the config, marker block and files. */
async function missing(ctx: GenCtx): Promise<string[]> {
  const config = ctx.cfg.components?.[NAME];
  if (config === undefined) {
    return [NOT_CONFIGURED];
  }
  const parts: string[] = [];
  const instructionFile = ctx.cfg.agentInstructionFile;
  const problem = markerProblem(await ctx.readFile(instructionFile));
  if (problem !== null) {
    parts.push(`${instructionFile} (${problem})`);
  }
  const { repoPath } = ctx.cfg;
  for (const file of config.filters.flatMap((filter) => filterFiles(repoPath, filter))) {
    if ((await ctx.readFile(file.path)) === null) {
      parts.push(file.path);
    }
  }
  return parts;
}

async function evaluate(ctx: EvalCtx): Promise<ResultRecord> {
  const config = ctx.cfg.components?.[NAME];
  const parts = await missing(ctx);
  if (config === undefined || parts.length > 0) {
    const message = `component not built: ${parts.join(", ")}; run Generate and apply first`;
    return notRunRecord(
      ctx,
      message,
      parts.map((part) => `missing: ${part}`),
    );
  }
  return evaluateBuilt(ctx, config);
}

function describe(): string {
  return (
    "Context Management cuts a noisy command's output down to what answers one stated " +
    "question. For each configured command it generates a jq or grep filter, a script that " +
    "runs the command through it, and instructions telling the agent to use the script. Each " +
    'filter declares a predicate, a required text or a jq test, that defines "contains the ' +
    'answer", so the check is deterministic. The live check runs the command, applies the ' +
    "filter, and passes only when the filtered output is smaller and still satisfies the " +
    "predicate; a filter that drops the answer is reported as failed."
  );
}

/** The Context Management component: jq/grep filters that reduce noisy commands to answers. */
export const contextManagement: Component = {
  name: NAME,
  title: "Context Management",
  dependsOn: [],
  evidenceFile: `.work/evidence/${NAME}.md`,
  describe,
  missing,
  plan,
  evaluate,
  decisions,
  proposeSettings,
  propose,
};
