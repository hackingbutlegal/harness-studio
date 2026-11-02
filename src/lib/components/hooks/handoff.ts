import type { AgentRunResult, HookRun, ToolCall } from "@/lib/agent/types";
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

type Handoff = Extract<Settings, { job: "handoff" }>;

const MAX_SAVED_CONTENT = 4000;

const LIMIT =
  "one headless session of one turn: it shows the Stop hook held that session until a handoff " +
  "file for it existed, not that the file is accurate, that an interactive session updates it " +
  "after later turns, or that the next session reads it";

const OPEN_QUESTIONS = [
  "does the handoff say what the session did, or only enough to pass the gate?",
  "does the next session read the newest handoff before starting?",
];

const PROMPT = "Reply with the single word ready.";

/** Repo-relative path of one session's handoff file. */
export function handoffPath(handoffDir: string, sessionId: string): string {
  return `${handoffDir}/${sessionId}.md`;
}

function filePathOf(input: unknown): string {
  if (typeof input !== "object" || input === null) return "";
  const path = (input as Record<string, unknown>)["file_path"];
  return typeof path === "string" ? path : "";
}

function wroteFile(calls: ToolCall[], path: string): boolean {
  return calls.some(
    (call) =>
      (call.name === "Write" || call.name === "Edit") && filePathOf(call.input).endsWith(path),
  );
}

function describeStop(hook: HookRun): string {
  const stderr = hook.stderr.trim() === "" ? "(empty)" : hook.stderr.trim();
  return truncate(`Stop hook exited ${hook.exitCode ?? "unknown"}; stderr: ${stderr}`);
}

type Facts = { stops: HookRun[]; content: string | null; wrote: boolean; path: string };

type Verdict = Pick<Outcome, "state" | "interpreted" | "gap">;

function exists(content: string | null): boolean {
  return content !== null && content.trim() !== "";
}

/** The verdict when the hook ran but gave up: it could not read its input and let the stop through. */
function gaveUp(first: HookRun, path: string): Verdict | undefined {
  if (first.exitCode !== 0 || !first.stderr.includes("could not evaluate")) return undefined;
  const note = truncate(first.stderr.trim());
  return {
    state: "blocked",
    interpreted: [`the hook could not evaluate the stop and let the session end: ${note}`],
    gap: `${path} was not required; fix what the hook reported and evaluate again`,
  };
}

function resultVerdict(first: HookRun, facts: Facts): Verdict {
  if (exists(facts.content) && facts.wrote) {
    const how =
      first.exitCode === 2
        ? "the hook blocked the first stop, the agent wrote the handoff, and the next stop was allowed"
        : "the agent wrote the handoff before its first stop and the hook allowed it";
    return { state: "established", interpreted: [how], gap: null };
  }
  if (!exists(facts.content)) {
    const why =
      first.exitCode === 2
        ? `the hook blocked the stop but the agent ended without writing ${facts.path}`
        : `the hook allowed the stop although ${facts.path} did not exist`;
    return {
      state: "failed",
      interpreted: [why],
      gap: `${why}; inspect the stream and the script`,
    };
  }
  const reason = `${facts.path} exists but the stream shows no Write to it, so who wrote it is unknown`;
  return { state: "not-established", interpreted: [reason], gap: reason };
}

function verdictOf(facts: Facts): Verdict {
  const [first] = facts.stops;
  if (first === undefined) {
    const reason = "the stream reported no Stop hook, so the gate is not observed";
    return { state: "not-established", interpreted: [reason], gap: reason };
  }
  return gaveUp(first, facts.path) ?? resultVerdict(first, facts);
}

function judge(run: AgentRunResult, path: string, content: string | null): Outcome {
  const stops = run.hooks.filter((hook) => hook.event === "Stop");
  const wrote = wroteFile(run.toolCalls, path);
  const observed = [
    ...stops.map(describeStop),
    exists(content)
      ? `${path} exists with ${content?.length ?? 0} characters`
      : `${path} is missing or empty`,
    wrote ? `the stream shows a Write to ${path}` : `the stream shows no Write to ${path}`,
  ];
  const base = { observed, openQuestions: OPEN_QUESTIONS, limit: LIMIT, evidencePaths: [] };
  return { ...base, ...verdictOf({ stops, content, wrote, path }) };
}

/**
 * Starts a one-turn session under the generated Stop hook and judges it: the first stop must
 * be blocked while the session's handoff file is missing, the stream must show the agent
 * writing that file, and the file must exist afterwards.
 */
function outcomeFor(run: AgentRunResult, path: string | null, content: string | null): Outcome {
  const incomplete =
    run.hooks.length === 0 && run.toolCalls.length === 0 && run.outcome !== "success";
  if (incomplete) {
    return notEstablished([runSummary(run)], `the run did not complete: ${run.outcome}`, LIMIT);
  }
  if (path === null) {
    const reason = "the run reported no session id, so the handoff path is unknown";
    return notEstablished([runSummary(run)], reason, LIMIT);
  }
  return judge(run, path, content);
}

export async function checkHandoff(ctx: EvalCtx, settings: Handoff): Promise<Outcome> {
  const settingsJson = runSettings(settings, `Edit(${settings.handoffDir}/*)`);
  const run = await runProbe(ctx, PROMPT, settingsJson, ["Read", "Write"]);
  const path = run.sessionId === null ? null : handoffPath(settings.handoffDir, run.sessionId);
  const content = path === null ? null : await ctx.readFile(path);
  const outcome = outcomeFor(run, path, content);
  const doc = {
    job: "handoff",
    prompt: PROMPT,
    handoffDir: settings.handoffDir,
    handoffPath: path,
    handoffContent: content?.slice(0, MAX_SAVED_CONTENT) ?? null,
    settings: settingsJson,
    ...runFacts(run),
  };
  return withEvidence(ctx, "handoff", doc, outcome, run);
}
