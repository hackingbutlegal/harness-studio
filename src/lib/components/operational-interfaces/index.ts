import { BadRequestError } from "@/lib/api/errors";
import {
  combine,
  commandChecks,
  type Outcome,
  readResults,
  viewCheck,
} from "@/lib/components/operational-interfaces/checks";
import { decisions, proposeSettings } from "@/lib/components/operational-interfaces/guide";
import { propose } from "@/lib/components/operational-interfaces/propose";
import type { OperationalInterfacesConfig } from "@/lib/components/operational-interfaces/config";
import { instructionBody } from "@/lib/components/operational-interfaces/generate";
import {
  commandScript,
  justfile,
  JUSTFILE_HEADER,
  JUSTFILE_PATH,
  scriptPath,
  STATUS_PATH,
  statusScript,
} from "@/lib/components/operational-interfaces/scripts";
import type { Component, EvalCtx, GenCtx } from "@/lib/components/types";
import type { TargetConfig } from "@/lib/config/target-config";
import { targetRevision } from "@/lib/evidence/git";
import type { ResultRecord } from "@/lib/evidence/record";
import { planChanges, type GenerationPlan } from "@/lib/generation/apply";
import type { FileChange } from "@/lib/generation/diff";
import { hasMarkerBlock, upsertMarkerBlock } from "@/lib/generation/markers";
import { notConfigured } from "@/lib/components/not-configured";

const NAME = "operational-interfaces";
/** Names `just` finds a justfile by; on a case-insensitive disk the first covers them all. */
const JUSTFILE_CANDIDATES = [JUSTFILE_PATH, "Justfile", ".justfile"];
const NO_CONFIG = notConfigured(NAME);
const EXAMPLE_CONFIG = JSON.stringify({
  components: {
    [NAME]: {
      commands: [
        {
          name: "changes",
          command: "git status --short",
          description: "List changed files",
          safe: true,
        },
      ],
    },
  },
});

function requireSettings(cfg: TargetConfig): OperationalInterfacesConfig {
  const settings = cfg.components?.[NAME];
  if (settings === undefined) {
    throw new BadRequestError(
      `${NAME}: target "${cfg.id}" has no components["${NAME}"] config; add one on the ` +
        `Generate tab, for example ${EXAMPLE_CONFIG}`,
    );
  }
  return settings;
}

/** Returns the first justfile the repo owns (one without the generated header), if any. */
async function repoJustfile(readFile: GenCtx["readFile"]): Promise<string | null> {
  for (const path of JUSTFILE_CANDIDATES) {
    const content = await readFile(path);
    if (content !== null && !content.startsWith(JUSTFILE_HEADER)) return path;
  }
  return null;
}

/** The recipe files `plan` writes, in order: one script per command, the view, the justfile. */
function recipeFiles(
  settings: OperationalInterfacesConfig,
  ownJustfile: string | null,
): [string, string][] {
  const files: [string, string][] = settings.commands.map((command) => [
    scriptPath(command.name),
    commandScript(command),
  ]);
  files.push([STATUS_PATH, statusScript()]);
  if (ownJustfile === null) files.push([JUSTFILE_PATH, justfile(settings.commands)]);
  return files;
}

async function plan(ctx: GenCtx): Promise<GenerationPlan> {
  const settings = requireSettings(ctx.cfg);
  const ownJustfile = await repoJustfile(ctx.readFile);
  const instructionPath = ctx.cfg.agentInstructionFile;
  const before = await ctx.readFile(instructionPath);
  const body = instructionBody(settings, ownJustfile);
  const changes: FileChange[] = [
    { path: instructionPath, before, after: upsertMarkerBlock(before ?? "", NAME, body) },
  ];
  for (const [path, after] of recipeFiles(settings, ownJustfile)) {
    changes.push({ path, before: await ctx.readFile(path), after });
  }
  return planChanges(changes);
}

/** Lists what `plan` would write that the repo lacks; without a config, says so instead. */
async function missing(ctx: GenCtx): Promise<string[]> {
  const settings = ctx.cfg.components?.[NAME];
  if (settings === undefined) return [NO_CONFIG];
  const parts: string[] = [];
  const instructionFile = ctx.cfg.agentInstructionFile;
  const instruction = await ctx.readFile(instructionFile);
  if (instruction === null || !hasMarkerBlock(instruction, NAME)) {
    parts.push(`${instructionFile} (no ${NAME} marker block)`);
  }
  for (const [path] of recipeFiles(settings, await repoJustfile(ctx.readFile))) {
    if ((await ctx.readFile(path)) === null) parts.push(path);
  }
  return parts;
}

function notBuilt(parts: string[]): Outcome {
  const message = `component not built: ${parts.join(", ")}; run Generate and apply first`;
  return {
    state: "not-established",
    observed: parts.map((part) => `missing: ${part}`),
    interpreted: [message],
    openQuestions: [],
    limit: "only file presence was checked; nothing was run",
    evidencePaths: [],
    gap: message,
  };
}

function drifted(cfg: TargetConfig, paths: string[]): Outcome {
  const named = paths.map((path) =>
    path === cfg.agentInstructionFile ? `${path} (${NAME} marker block)` : path,
  );
  return {
    state: "failed",
    observed: named.map((path) => `drifted: ${path} differs from what the config generates`),
    interpreted: [
      "the files on disk differ from what the app-owned config generates now (edited after " +
        "apply, or the config changed since), so no recipe was run",
    ],
    openQuestions: ["who changed it, and should the change go into the app-owned config?"],
    limit: "only file contents were compared; nothing was run",
    evidencePaths: [],
    gap: `drifted from the approved content: ${named.join(", ")}; regenerate and apply`,
  };
}

function approvedContent(generated: GenerationPlan): (path: string) => string {
  return (path) => {
    const change = generated.changes.find((c) => c.path === path);
    if (change === undefined) {
      throw new Error(`${NAME}: no approved content for ${path}; the plan does not write it`);
    }
    return change.after;
  };
}

async function liveCheck(ctx: EvalCtx): Promise<Outcome> {
  const parts = await missing(ctx);
  if (parts.length > 0) return notBuilt(parts);
  const settings = requireSettings(ctx.cfg);
  const generated = await plan(ctx);
  const changed = generated.changes.filter((c) => c.before !== c.after).map((c) => c.path);
  if (changed.length > 0) return drifted(ctx.cfg, changed);
  const approved = approvedContent(generated);
  const results = await readResults(ctx);
  const checks = [
    await viewCheck(ctx, approved(STATUS_PATH), results),
    ...(await commandChecks(ctx, settings.commands, approved)),
  ];
  return combine(checks, settings, results);
}

async function evaluate(ctx: EvalCtx): Promise<ResultRecord> {
  const outcome = await liveCheck(ctx);
  return {
    component: NAME,
    ...outcome,
    ranAt: ctx.now().toISOString(),
    targetRevision: await targetRevision(ctx.cfg.repoPath, ctx.run),
  };
}

function describe(): string {
  return (
    "Operational Interfaces turns the commands you keep retyping into named recipes " +
    "(one script each, plus a thin justfile) and lists them in the agent instruction file, " +
    "with a status view that prints each component's state from .work/results. The Studio UI " +
    "and those files are two interfaces over one source of truth, so the view reads the same " +
    "records the UI does. The live check refuses to run a recipe that differs from what the " +
    "app-owned config generates, compares the view's output with the result files, and runs " +
    "each command marked safe. Commands not marked safe are checked by content only, so " +
    "whether they work stays unproven."
  );
}

/** The Operational Interfaces component: named command recipes and a status view. */
export const operationalInterfaces: Component = {
  name: NAME,
  title: "Operational Interfaces",
  dependsOn: ["local-validation"],
  evidenceFile: `.work/evidence/${NAME}.md`,
  describe,
  missing,
  plan,
  evaluate,
  decisions,
  proposeSettings,
  propose,
};
