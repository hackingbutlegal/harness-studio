import type { AgentRunResult, HookRun } from "@/lib/agent/types";
import {
  commandOf,
  notEstablished,
  runFacts,
  runProbe,
  runSettings,
  runSummary,
  truncate,
  withEvidence,
  type Outcome,
} from "@/lib/components/hooks/probe";
import type { Settings } from "@/lib/components/hooks/settings";
import type { EvalCtx } from "@/lib/components/types";

type Observe = Extract<Settings, { job: "observe" }>;

const PROBE_COMMAND = "echo harness-studio-observe";

const LIMIT =
  "one successful Bash call on one run: it shows the hook logged that call, not other tools, " +
  "failed calls, concurrent calls or the order of lines";

const OPEN_QUESTIONS = [
  "does a failed tool call reach the log? PostToolUse fires for completed calls only",
  "are lines kept whole when several tool calls finish at the same time?",
];

const PROMPT =
  `Run exactly this shell command with the Bash tool: \`${PROBE_COMMAND}\`. ` +
  "Then reply with the single word done.";

function logLines(content: string | null): string[] {
  return (content ?? "").split("\n").filter((line) => line.trim() !== "");
}

function lineToolUseId(line: string): unknown {
  try {
    return (JSON.parse(line) as Record<string, unknown>)["tool_use_id"];
  } catch {
    return undefined;
  }
}

function hookObserved(hook: HookRun | undefined): string {
  if (hook === undefined) return "no PostToolUse hook was reported";
  const stderr = hook.stderr.trim() === "" ? "(empty)" : hook.stderr.trim();
  return truncate(`PostToolUse hook exited ${hook.exitCode ?? "unknown"}; stderr: ${stderr}`);
}

type Delta = { before: number; added: string[] };

type Verdict = Pick<Outcome, "state" | "interpreted" | "gap">;

function verdictOf(hook: HookRun | undefined, matched: boolean, logFile: string): Verdict {
  if (hook === undefined) {
    const reason = "the stream reported no PostToolUse hook, so the event is not observed";
    return { state: "not-established", interpreted: [reason], gap: reason };
  }
  if (hook.exitCode !== 0) {
    return {
      state: "failed",
      interpreted: [`the observe hook exited ${hook.exitCode ?? "unknown"}, not 0`],
      gap: "the observe hook errored; inspect the script",
    };
  }
  if (matched) {
    return {
      state: "established",
      interpreted: ["the PostToolUse hook ran and the log gained a line for that tool call"],
      gap: null,
    };
  }
  const note = hook.stderr.trim();
  return note === ""
    ? {
        state: "failed",
        interpreted: ["the hook ran without error but wrote no line for the call"],
        gap: `${logFile} gained no line for the tool call; inspect the script`,
      }
    : {
        state: "blocked",
        interpreted: [`the hook declined to write: ${truncate(note)}`],
        gap: `${logFile} gained no line for the tool call; fix what the hook reported`,
      };
}

function judge(run: AgentRunResult, settings: Observe, delta: Delta): Outcome {
  const hook = run.hooks.find((h) => h.event === "PostToolUse");
  const ids = new Set(run.toolCalls.map((call) => call.toolUseId));
  const match = delta.added.find((line) => ids.has(String(lineToolUseId(line))));
  const observed = [
    hookObserved(hook),
    `${settings.logFile} had ${delta.before} line(s) before and gained ${delta.added.length}`,
    match === undefined ? "no new line carries a tool_use_id from the stream" : truncate(match),
  ];
  const base = { observed, openQuestions: OPEN_QUESTIONS, limit: LIMIT, evidencePaths: [] };
  return { ...base, ...verdictOf(hook, match !== undefined, settings.logFile) };
}

/**
 * Asks Claude to run one command under the generated PostToolUse hook and judges it: the
 * stream must report the hook and the log must gain a line for the call's tool_use_id.
 */
export async function checkObserve(ctx: EvalCtx, settings: Observe): Promise<Outcome> {
  const before = logLines(await ctx.readFile(settings.logFile));
  const settingsJson = runSettings(settings, "Bash(echo:*)");
  const run = await runProbe(ctx, PROMPT, settingsJson);
  const after = logLines(await ctx.readFile(settings.logFile));
  const delta: Delta = { before: before.length, added: after.slice(before.length) };
  const ranProbe = run.toolCalls.some(
    (call) => call.name === "Bash" && commandOf(call.input).includes("harness-studio-observe"),
  );
  const outcome = ranProbe
    ? judge(run, settings, delta)
    : notEstablished(
        [runSummary(run)],
        `the agent did not run \`${PROBE_COMMAND}\` with the Bash tool, so the hook was not exercised`,
        LIMIT,
      );
  const doc = {
    job: "observe",
    prompt: PROMPT,
    logFile: settings.logFile,
    linesBefore: before.length,
    linesAdded: delta.added,
    settings: settingsJson,
    ...runFacts(run),
  };
  return withEvidence(ctx, "observe", doc, outcome, run);
}
