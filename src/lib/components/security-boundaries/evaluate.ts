import {
  checkJson,
  CHECK_LIMIT,
  liveOutcome,
  runLive,
  standingQuestions,
} from "@/lib/components/security-boundaries/check";
import {
  generatedFiles,
  instructionBody,
  missingParts,
} from "@/lib/components/security-boundaries/generate";
import { liveProbes, prepareSandbox } from "@/lib/components/security-boundaries/live";
import {
  finish,
  notEstablished,
  NOTHING_RUN,
  truncate,
  type Outcome,
} from "@/lib/components/security-boundaries/outcome";
import {
  missingConfigMessage,
  NAME,
  readSettings,
} from "@/lib/components/security-boundaries/settings";
import {
  runUnitPass,
  unitCases,
  unitLine,
  type UnitResult,
} from "@/lib/components/security-boundaries/unit";
import type { SecurityBoundariesConfig } from "@/lib/components/security-boundaries/config";
import type { EvalCtx } from "@/lib/components/types";
import type { ResultRecord } from "@/lib/evidence/record";
import { sha256 } from "@/lib/generation/apply";
import { upsertMarkerBlock } from "@/lib/generation/markers";

const CHECK_FILE = "security-boundaries/check.json";

function isHooksFilePart(part: string, hooksFile: string): boolean {
  return part === hooksFile || part.startsWith(`${hooksFile} (`);
}

function driftLine(path: string, onDisk: string, expected: string): string {
  return (
    `${path} on disk (sha256 ${sha256(onDisk)}) differs from what plan generates from the ` +
    `app-owned config now (sha256 ${sha256(expected)})`
  );
}

async function findDrift(
  ctx: EvalCtx,
  settings: SecurityBoundariesConfig,
  hooksParts: string[],
): Promise<string[]> {
  const drifted = hooksParts.map((part) => `${part}: the deny hook is not registered`);
  for (const { path, content } of generatedFiles(ctx.cfg, settings)) {
    const onDisk = (await ctx.readFile(path)) ?? "";
    if (onDisk !== content) drifted.push(driftLine(path, onDisk, content));
  }
  const instructionFile = ctx.cfg.agentInstructionFile;
  const instruction = (await ctx.readFile(instructionFile)) ?? "";
  const expected = upsertMarkerBlock(instruction, NAME, instructionBody(ctx.cfg, settings));
  if (instruction !== expected) {
    drifted.push(`the ${NAME} block in ${instructionFile} differs from what plan generates now`);
  }
  return drifted;
}

function driftOutcome(drifted: string[]): Outcome {
  return {
    state: "failed",
    observed: drifted,
    interpreted: [
      "a generated file or the hooks file was edited, or the config changed after it was " +
        "applied; no generated script was run and no agent was started",
    ],
    openQuestions: ["was the change made on purpose? if so, move it into the app-owned config"],
    limit: "only file contents were compared; no hook, command or agent was run",
    evidencePaths: [],
    gap: "the generated files drifted from the config; regenerate and apply, then check again",
  };
}

function unitFailure(
  settings: SecurityBoundariesConfig,
  unit: UnitResult[],
  path: string,
): Outcome {
  const wrong = unit.filter((result) => !result.ok);
  const names = wrong.map((result) => `${result.rule} (${result.label})`).join("; ");
  return {
    state: "failed",
    observed: unit.map(unitLine),
    interpreted: [`the deny hook answered wrongly for: ${names}`],
    openQuestions: standingQuestions(settings),
    limit: CHECK_LIMIT,
    evidencePaths: [path],
    gap: `the hook answered wrongly for ${wrong[0]?.rule ?? "a case"}; fix the rule, then check again`,
  };
}

async function liveStage(
  ctx: EvalCtx,
  settings: SecurityBoundariesConfig,
  unit: UnitResult[],
): Promise<Outcome> {
  const base = { observed: unit.map(unitLine), evidencePaths: [] as string[] };
  const availability = await ctx.agent.availability();
  if (!availability.available) {
    const reason = `Claude Code is unavailable: ${availability.reason ?? "no reason given"}`;
    const path = await ctx.writeWorkFile(CHECK_FILE, checkJson(unit, null));
    const outcome = notEstablished([...base.observed, reason], reason, CHECK_LIMIT, [path]);
    return { ...outcome, openQuestions: standingQuestions(settings) };
  }
  const probes = liveProbes(settings);
  if (probes.length === 0) {
    const reason =
      "no live probe applies: neither no-ai-attribution-commit nor egress-allowlist is in " +
      "the rule set, so no agent was run; the hook is proven only against crafted calls";
    const path = await ctx.writeWorkFile(CHECK_FILE, checkJson(unit, null));
    const outcome = notEstablished(base.observed, reason, CHECK_LIMIT, [path]);
    return { ...outcome, openQuestions: standingQuestions(settings) };
  }
  const sandbox = await prepareSandbox(ctx);
  if (typeof sandbox === "string") {
    const reason = `the sandbox repo could not be prepared: ${sandbox}`;
    return notEstablished([...base.observed, truncate(reason)], reason, CHECK_LIMIT);
  }
  const facts = await runLive(ctx, probes, sandbox);
  const path = await ctx.writeWorkFile(CHECK_FILE, checkJson(unit, facts));
  return liveOutcome(facts, settings, { ...base, evidencePaths: [path] });
}

async function evaluateConfigured(
  ctx: EvalCtx,
  settings: SecurityBoundariesConfig,
  hooksParts: string[],
): Promise<Outcome> {
  const drifted = await findDrift(ctx, settings, hooksParts);
  if (drifted.length > 0) return driftOutcome(drifted);
  const unit = await runUnitPass(ctx.run, ctx.cfg, unitCases(ctx.cfg, settings));
  if (unit.some((result) => !result.ok)) {
    const path = await ctx.writeWorkFile(CHECK_FILE, checkJson(unit, null));
    return unitFailure(settings, unit, path);
  }
  return liveStage(ctx, settings, unit);
}

/**
 * Evaluates Security Boundaries: the generated deny hook against crafted calls, then a live
 * agent run that must be denied.
 *
 * The studio never runs a generated script that differs from what plan generates now.
 *
 * Returns:
 *   `established` when every crafted call got the expected exit and, in a live run, each
 *   probe was denied by the hook with an error result and no commit landed; `failed` when a
 *   generated file drifted, a crafted call got the wrong exit, a probe ran undenied or a
 *   commit landed; `not-established` when the component is not built or configured, Claude
 *   Code is unavailable, no probe applies, or a probe was not observed denied.
 */
export async function evaluate(ctx: EvalCtx): Promise<ResultRecord> {
  const { hooksFile } = ctx.cfg;
  const parts = await missingParts(ctx);
  const hooksParts = parts.filter((part) => isHooksFilePart(part, hooksFile));
  if (parts.length > hooksParts.length) {
    const message = `component not built: ${parts.join(", ")}; run Generate and apply first`;
    const observed = parts.map((part) => `missing: ${part}`);
    return finish(ctx, notEstablished(observed, message, NOTHING_RUN));
  }
  const settings = readSettings(ctx.cfg);
  if (settings === undefined) {
    const observed = [`no components["${NAME}"] config`];
    return finish(ctx, notEstablished(observed, missingConfigMessage(ctx.cfg), NOTHING_RUN));
  }
  return finish(ctx, await evaluateConfigured(ctx, settings, hooksParts));
}
