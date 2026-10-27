import { BadRequestError } from "@/lib/api/errors";
import { notRun, runCheck, type Outcome } from "@/lib/components/deterministic-tools/check";
import {
  EXAMPLE_CONFIG,
  type DeterministicToolsConfig,
} from "@/lib/components/deterministic-tools/config";
import {
  artifactPaths,
  generatedFiles,
  instructionBody,
  NAME,
} from "@/lib/components/deterministic-tools/generate";
import type { Component, EvalCtx, GenCtx } from "@/lib/components/types";
import type { TargetConfig } from "@/lib/config/target-config";
import { targetRevision } from "@/lib/evidence/git";
import type { ResultRecord } from "@/lib/evidence/record";
import { planChanges, type GenerationPlan } from "@/lib/generation/apply";
import type { FileChange } from "@/lib/generation/diff";
import { hasMarkerBlock, upsertMarkerBlock } from "@/lib/generation/markers";

const CONFIG_KEY = `components["${NAME}"]`;

function limitFor(settings: DeterministicToolsConfig): string {
  return (
    "Semgrep matches are syntactic: a match is not a finding, and no match does not prove " +
    "the API is absent in forms the patterns miss; coverage counts tracked files ending in " +
    `${settings.extensions.join(", ")} under ${settings.paths.join(", ")} as git lists them; ` +
    "source changes are detected by HEAD, the untracked-file list and per-file content hashes"
  );
}

function settingsOf(cfg: TargetConfig): DeterministicToolsConfig | undefined {
  return cfg.components?.[NAME];
}

function requireSettings(cfg: TargetConfig): DeterministicToolsConfig {
  const settings = settingsOf(cfg);
  if (settings === undefined) {
    throw new BadRequestError(
      `${NAME}: target "${cfg.id}" has no ${CONFIG_KEY} config; confirm the target with ` +
        `one, for example: ${JSON.stringify({ [NAME]: EXAMPLE_CONFIG })}`,
    );
  }
  return settings;
}

async function plan(ctx: GenCtx): Promise<GenerationPlan> {
  const { cfg, readFile } = ctx;
  const settings = requireSettings(cfg);
  const instructionPath = cfg.agentInstructionFile;
  const instructionBefore = await readFile(instructionPath);
  const changes: FileChange[] = [
    {
      path: instructionPath,
      before: instructionBefore,
      after: upsertMarkerBlock(instructionBefore ?? "", NAME, instructionBody(settings)),
    },
  ];
  for (const [path, content] of generatedFiles(settings)) {
    changes.push({ path, before: await readFile(path), after: content });
  }
  return planChanges(changes);
}

/** Lists what `plan` would write that the repo lacks; a missing config is listed first. */
async function missing(ctx: GenCtx): Promise<string[]> {
  const settings = settingsOf(ctx.cfg);
  if (settings === undefined) {
    return [`${CONFIG_KEY} config (not set; add it when confirming the target)`];
  }
  const parts: string[] = [];
  const instructionFile = ctx.cfg.agentInstructionFile;
  const instruction = await ctx.readFile(instructionFile);
  if (instruction === null || !hasMarkerBlock(instruction, NAME)) {
    parts.push(`${instructionFile} (no ${NAME} marker block)`);
  }
  for (const [path] of generatedFiles(settings)) {
    if ((await ctx.readFile(path)) === null) parts.push(path);
  }
  return parts;
}

function notBuiltOutcome(parts: string[]): Outcome {
  const message = `component not built: ${parts.join(", ")}; run Generate and apply first`;
  return notRun("not-established", message, [], []);
}

async function record(
  ctx: EvalCtx,
  settings: DeterministicToolsConfig | undefined,
  outcome: Outcome,
  evidence: { observed: string[]; evidencePaths: string[] },
): Promise<ResultRecord> {
  const evidencePaths = [...evidence.evidencePaths];
  if (settings !== undefined) {
    const content = `${JSON.stringify(outcome.scan, null, 2)}\n`;
    evidencePaths.push(await ctx.writeWorkFile(artifactPaths(settings).recordWork, content));
  }
  return {
    component: NAME,
    state: outcome.state,
    observed: evidence.observed,
    interpreted: outcome.interpreted,
    openQuestions: outcome.openQuestions,
    limit:
      settings === undefined
        ? "nothing was checked: the component has no config"
        : limitFor(settings),
    evidencePaths,
    gap: outcome.gap,
    ranAt: ctx.now().toISOString(),
    targetRevision: await targetRevision(ctx.cfg.repoPath, ctx.run),
  };
}

async function evaluate(ctx: EvalCtx): Promise<ResultRecord> {
  const parts = await missing(ctx);
  const settings = settingsOf(ctx.cfg);
  if (parts.length > 0 || settings === undefined) {
    const observed = parts.map((part) => `missing: ${part}`);
    return record(ctx, settings, notBuiltOutcome(parts), { observed, evidencePaths: [] });
  }
  const { outcome, run } = await runCheck(ctx, settings);
  return record(ctx, settings, outcome, run);
}

function describe(): string {
  return (
    "Deterministic Tools answers one concrete code question, such as where an API is called, " +
    "with a named Semgrep rule instead of the agent reading files by hand. It generates the " +
    "rule, a scan script, and should-match and should-not-match cases that keep the rule " +
    "honest. The live check runs both cases, scans the configured paths, and compares the " +
    "files Semgrep scanned with every tracked file it was expected to scan, so a silently " +
    "skipped file, a scan error, or a source change during the scan blocks the result. " +
    "Matches are saved for review and never counted as findings."
  );
}

/** The Deterministic Tools component: a Semgrep rule, its regression cases and a scan. */
export const deterministicTools: Component = {
  name: NAME,
  title: "Deterministic Tools",
  dependsOn: [],
  evidenceFile: `.work/evidence/${NAME}.md`,
  describe,
  missing,
  plan,
  evaluate,
};
