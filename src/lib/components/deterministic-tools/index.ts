import { BadRequestError } from "@/lib/api/errors";
import {
  notRun,
  runCheck,
  unsavedEvidence,
  type Outcome,
} from "@/lib/components/deterministic-tools/check";
import {
  EXAMPLE_CONFIG,
  type DeterministicToolsConfig,
} from "@/lib/components/deterministic-tools/config";
import { decisions, proposeSettings } from "@/lib/components/deterministic-tools/guide";
import { propose } from "@/lib/components/deterministic-tools/propose";
import {
  artifactPaths,
  generatedFiles,
  instructionBody,
  NAME,
} from "@/lib/components/deterministic-tools/generate";
import type { Component, EvalCtx, GenCtx } from "@/lib/components/types";
import type { TargetConfig } from "@/lib/config/target-config";
import { targetRevision } from "@/lib/evidence/git";
import { limitFrom } from "@/lib/evidence/limit";
import type { ResultRecord } from "@/lib/evidence/record";
import { planChanges, type GenerationPlan } from "@/lib/generation/apply";
import type { FileChange } from "@/lib/generation/diff";
import { hasMarkerBlock, upsertMarkerBlock } from "@/lib/generation/markers";
import { notConfigured } from "@/lib/components/not-configured";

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
      `${NAME}: target "${cfg.id}" has no ${CONFIG_KEY} config; add one on the Generate ` +
        `tab, for example: ${JSON.stringify({ [NAME]: EXAMPLE_CONFIG })}`,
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
  for (const [path, content] of generatedFiles(cfg.repoPath, settings)) {
    changes.push({ path, before: await readFile(path), after: content });
  }
  return planChanges(changes);
}

/** Why the instruction file does not count as built, or null when its marker block is there. */
function instructionGap(path: string, content: string | null): string | null {
  const absent = `${path} (no ${NAME} marker block)`;
  if (content === null) return absent;
  try {
    return hasMarkerBlock(content, NAME) ? null : absent;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return `${path} (${message}; fix the markers by hand)`;
  }
}

/**
 * Lists what `plan` would write that the repo lacks; a missing config is listed first. A
 * malformed marker block is listed with the reason rather than thrown.
 */
async function missing(ctx: GenCtx): Promise<string[]> {
  const settings = settingsOf(ctx.cfg);
  if (settings === undefined) {
    return [notConfigured(NAME)];
  }
  const parts: string[] = [];
  const instructionFile = ctx.cfg.agentInstructionFile;
  const gap = instructionGap(instructionFile, await ctx.readFile(instructionFile));
  if (gap !== null) parts.push(gap);
  for (const [path] of generatedFiles(ctx.cfg.repoPath, settings)) {
    if ((await ctx.readFile(path)) === null) parts.push(path);
  }
  return parts;
}

function notBuiltOutcome(parts: string[]): Outcome {
  const message = `component not built: ${parts.join(", ")}; run Generate and apply first`;
  return notRun("not-established", message, [], []);
}

/**
 * Saves the scan record and returns the outcome to report: the same one, or, when the save
 * fails, a `not-established` one that also says how the check had ended.
 */
async function saveScanRecord(
  ctx: EvalCtx,
  settings: DeterministicToolsConfig,
  outcome: Outcome,
  evidencePaths: string[],
): Promise<Outcome> {
  const rel = artifactPaths(settings).recordWork;
  try {
    evidencePaths.push(await ctx.writeWorkFile(rel, `${JSON.stringify(outcome.scan, null, 2)}\n`));
    return outcome;
  } catch (error) {
    const unsaved = unsavedEvidence(rel, error);
    const ended = outcome.gap === null ? outcome.state : `${outcome.state}: ${outcome.gap}`;
    unsaved.interpreted.push(`before the save failed, the check ended ${ended}`);
    return unsaved;
  }
}

async function record(
  ctx: EvalCtx,
  settings: DeterministicToolsConfig | undefined,
  checked: Outcome,
  evidence: { observed: string[]; evidencePaths: string[] },
): Promise<ResultRecord> {
  const evidencePaths = [...evidence.evidencePaths];
  const outcome =
    settings === undefined ? checked : await saveScanRecord(ctx, settings, checked, evidencePaths);
  return {
    component: NAME,
    state: outcome.state,
    observed: evidence.observed,
    interpreted: outcome.interpreted,
    openQuestions: outcome.openQuestions,
    limit: limitFrom(
      ctx.cfg,
      settings === undefined
        ? "nothing was checked: the component has no config"
        : limitFor(settings),
    ),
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
  decisions,
  proposeSettings,
  propose,
};
