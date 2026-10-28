import type { AgentRunResult, HookRun } from "@/lib/agent/types";
import {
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

type Enrich = Extract<Settings, { job: "enrich" }>;

const LIMIT =
  "one session start with one file: it shows the hook delivered the file and the agent could " +
  "repeat a line from it, not that the agent uses the context, or that resumed sessions and " +
  "compaction reload it";

const OPEN_QUESTIONS = [
  "does the context file stay within the size Claude Code accepts from a hook?",
  "is the context reloaded when a session resumes or is compacted?",
];

const PROMPT =
  "A line starting with `harness-studio context:` and the content of a file appear in your " +
  "context. Reply with the first line of that file that is neither empty nor a heading, copied " +
  "exactly and nothing else. Reply with the single word none if you see no such context.";

type Needles = { first: string; distinctive: string };

function squash(text: string): string {
  return text.replaceAll(/\s+/g, " ").trim();
}

/** The file's first non-empty line and its first non-empty, non-heading line, if any. */
export function needlesOf(content: string): Needles | undefined {
  const lines = content.split("\n").map((line) => line.trim());
  const first = lines.find((line) => line !== "");
  const distinctive = lines.find((line) => line !== "" && !line.startsWith("#"));
  return first === undefined || distinctive === undefined ? undefined : { first, distinctive };
}

function hookObserved(hook: HookRun | undefined): string {
  if (hook === undefined) return "no SessionStart hook was reported";
  return truncate(`SessionStart hook exited ${hook.exitCode ?? "unknown"}; stdout: ${hook.stdout}`);
}

function judge(run: AgentRunResult, settings: Enrich, needles: Needles): Outcome {
  const hook = run.hooks.find((h) => h.event === "SessionStart");
  const reply = run.resultText ?? "";
  const observed = [
    hookObserved(hook),
    truncate(`the agent replied: ${reply || "(nothing)"}`),
    `looked for the file line: ${truncate(needles.distinctive)}`,
  ];
  const base = { observed, openQuestions: OPEN_QUESTIONS, limit: LIMIT, evidencePaths: [] };
  if (hook === undefined) {
    const reason = "the stream reported no SessionStart hook, so delivery is not observed";
    return { ...base, state: "not-established", interpreted: [reason], gap: reason };
  }
  const header = `harness-studio context: ${settings.contextFile}`;
  if (
    hook.exitCode !== 0 ||
    !hook.stdout.startsWith(header) ||
    !hook.stdout.includes(needles.first)
  ) {
    return {
      ...base,
      state: "failed",
      interpreted: [`the hook did not print "${header}" followed by the file's first line`],
      gap: "the enrich hook did not deliver the context file; inspect the script and the file",
    };
  }
  if (!squash(reply).includes(squash(needles.distinctive))) {
    const reason = "the hook delivered the file but the agent did not repeat its line";
    return { ...base, state: "not-established", interpreted: [reason], gap: reason };
  }
  return {
    ...base,
    state: "established",
    interpreted: [
      "the hook printed the file at session start and the agent repeated a line from it",
    ],
    gap: null,
  };
}

/**
 * Starts a session with the generated SessionStart hook and judges it: the hook output must
 * carry the file and the agent's answer must contain a distinctive line of it.
 */
export async function checkEnrich(ctx: EvalCtx, settings: Enrich): Promise<Outcome> {
  const needles = needlesOf((await ctx.readFile(settings.contextFile)) ?? "");
  if (needles === undefined) {
    const reason =
      `${settings.contextFile} has no line other than headings and blanks to look for; ` +
      "write the context into the file";
    return {
      state: "blocked",
      observed: [reason],
      interpreted: ["the target side has no context for the hook to deliver"],
      openQuestions: [],
      limit: LIMIT,
      evidencePaths: [],
      gap: reason,
    };
  }
  const settingsJson = runSettings(settings, "Bash(echo:*)");
  const run = await runProbe(ctx, PROMPT, settingsJson);
  const outcome =
    run.hooks.length === 0 && run.toolCalls.length === 0 && run.outcome !== "success"
      ? notEstablished([runSummary(run)], `the run did not complete: ${run.outcome}`, LIMIT)
      : judge(run, settings, needles);
  const doc = {
    job: "enrich",
    prompt: PROMPT,
    contextFile: settings.contextFile,
    expectedFirstLine: needles.first,
    expectedLine: needles.distinctive,
    settings: settingsJson,
    ...runFacts(run),
  };
  return withEvidence(ctx, "enrich", doc, outcome, run);
}
