import { agentCheck } from "@/lib/components/telemetry/check";
import { mergedHooksFile, missingParts, wantedHooks } from "@/lib/components/telemetry/generate";
import {
  finish,
  LIMIT,
  notEstablished,
  truncate,
  type Outcome,
} from "@/lib/components/telemetry/outcome";
import { probeRedaction } from "@/lib/components/telemetry/probe";
import {
  DECISION_SCRIPT,
  decisionScript,
  LEDGER_SCRIPT,
  ledgerAppendScript,
} from "@/lib/components/telemetry/script";
import {
  missingConfigMessage,
  NAME,
  readSettings,
  type Settings,
} from "@/lib/components/telemetry/settings";
import type { EvalCtx } from "@/lib/components/types";
import type { ResultRecord } from "@/lib/evidence/record";
import { sha256 } from "@/lib/generation/apply";

function failed(observed: string[], drift: string[]): Outcome {
  return {
    state: "failed",
    observed,
    interpreted: [
      "a generated file was edited, or the config changed after it was applied; no repo file " +
        "that differs was run",
    ],
    openQuestions: ["was the file edited on purpose? if so, move the change into the config"],
    limit: "only file content was compared; nothing was run",
    evidencePaths: [],
    gap: `${drift.join(", ")} drifted from the generated content; regenerate and apply`,
  };
}

function differs(path: string, onDisk: string | null, expected: string): string {
  const disk = onDisk === null ? "absent" : `sha256 ${sha256(onDisk)}`;
  return `${path} on disk (${disk}) differs from what plan generates now (sha256 ${sha256(expected)})`;
}

async function driftOutcome(ctx: EvalCtx, settings: Settings): Promise<Outcome | undefined> {
  const hooksFile = ctx.cfg.hooksFile;
  const hooksBefore = await ctx.readFile(hooksFile);
  const expected: [string, string | null, string][] = [
    [LEDGER_SCRIPT, await ctx.readFile(LEDGER_SCRIPT), ledgerAppendScript(settings)],
    [DECISION_SCRIPT, await ctx.readFile(DECISION_SCRIPT), decisionScript()],
    [hooksFile, hooksBefore, mergedHooksFile(hooksFile, hooksBefore, wantedHooks(settings.events))],
  ];
  const drifted = expected.filter(([, onDisk, want]) => onDisk !== want);
  if (drifted.length === 0) return undefined;
  const observed = drifted.map(([path, onDisk, want]) => differs(path, onDisk, want));
  return failed(
    observed,
    drifted.map(([path]) => path),
  );
}

function leakedOutcome(observed: string[], line: string, paths: string[]): Outcome {
  return {
    state: "failed",
    observed: [...observed, `probe ledger line: ${truncate(line)}`],
    interpreted: [
      "the generated writer wrote a line that still holds a secret, or no [redacted] mask; " +
        "it would put credentials in the ledger",
    ],
    openQuestions: ["which redaction rule missed the sample, and does the writer match plan?"],
    limit: LIMIT,
    evidencePaths: paths,
    gap: `${LEDGER_SCRIPT} does not mask the sample secrets; regenerate it and run again`,
  };
}

function blockedWriter(observed: string[], reason: string, paths: string[]): Outcome {
  return {
    state: "blocked",
    observed: [...observed, reason],
    interpreted: [`the ledger writer did not produce a line: ${reason}`],
    openQuestions: ["is node on PATH for hooks, and is .work writable (not a symlink)?"],
    limit: LIMIT,
    evidencePaths: paths,
    gap: "the ledger writer could not be exercised; fix the cause above and run again",
  };
}

async function evaluateBuilt(ctx: EvalCtx, settings: Settings): Promise<Outcome> {
  const drift = await driftOutcome(ctx, settings);
  if (drift !== undefined) return drift;
  const observed = [`${LEDGER_SCRIPT}, ${DECISION_SCRIPT} and the hooks file match plan`];
  const probe = await probeRedaction(ctx);
  const paths = probe.path === undefined ? [] : [probe.path];
  if (probe.kind === "unwritten") return blockedWriter(observed, probe.reason, paths);
  if (probe.kind === "leaked") return leakedOutcome(observed, probe.line, paths);
  observed.push(`redaction probe line: ${truncate(probe.line)}`);
  const avail = await ctx.agent.availability();
  if (!avail.available) {
    const reason = `Claude Code is unavailable: ${avail.reason ?? "no reason given"}`;
    return notEstablished(
      [...observed, reason],
      `${reason}; the hooks were not run by an agent`,
      paths,
    );
  }
  if (!settings.events.includes("PostToolUse")) {
    const reason = "events omits PostToolUse, so tool calls cannot be covered by this check";
    return notEstablished(observed, `${reason}; add PostToolUse to events`, paths);
  }
  return agentCheck(ctx, settings, {
    observed,
    evidencePaths: paths,
    redactionSample: probe.line,
  });
}

/**
 * Evaluates Telemetry live: the redaction probe, then one agent run under the generated hooks.
 *
 * Returns:
 *   `established` when every tool_use id has a PostToolUse ledger line, Pre and Post counts
 *   match, a RunSummary with the stream's models exists and the stream shows the hooks;
 *   `blocked` when hooks ran but a line is missing (the id is kept) or the writer could not
 *   run; `failed` when a generated script or the hooks file differs from plan, or the writer
 *   leaks the sample secrets; `not-established` when the component is not built or
 *   configured, Claude Code is unavailable, or the run could not be observed.
 */
export async function evaluate(ctx: EvalCtx): Promise<ResultRecord> {
  const parts = await missingParts(ctx);
  if (parts.length > 0) {
    const message = `component not built: ${parts.join(", ")}; run Generate and apply first`;
    const observed = parts.map((part) => `missing: ${part}`);
    return finish(ctx, notEstablished(observed, message));
  }
  const settings = readSettings(ctx.cfg);
  if (settings === undefined) {
    const message = missingConfigMessage(ctx.cfg);
    return finish(ctx, notEstablished([`no components["${NAME}"] config`], message));
  }
  return finish(ctx, await evaluateBuilt(ctx, settings));
}
