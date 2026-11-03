/**
 * The settings proposal job: make sure the code graph is current, query it, build the
 * prompt, run Claude Code once, validate what came back, and preserve everything under
 * `.work/settings-proposal/<component>/`. The config is never written here.
 */
import type { HandlerDeps } from "@/lib/api/handlers";
import type { AgentHost } from "@/lib/agent/policy";
import type { AgentRunResult, ModelAlias } from "@/lib/agent/types";
import { progressFrom, recordedCalls } from "@/lib/baseline/capture";
import type { ComponentName } from "@/lib/components/registry";
import type { Component } from "@/lib/components/types";
import type { TargetConfig } from "@/lib/config/target-config";
import { targetRevision } from "@/lib/evidence/git";
import { sha256 } from "@/lib/generation/apply";
import type { JobFn } from "@/lib/jobs/job-runner";
import { ensureCodeGraph } from "@/lib/settings-proposal/code-graph/index-job";
import { codeGraphContext, type CodeGraph } from "@/lib/settings-proposal/code-graph/query";
import type { CheckIo } from "@/lib/settings-proposal/cross-checks";
import { extractJsonBlock, parseEnvelope, type Envelope } from "@/lib/settings-proposal/envelope";
import { proposalPrompt } from "@/lib/settings-proposal/prompt";
import {
  hashKey,
  proposalDir,
  recordFile,
  serializeRecord,
  type ProposalRecord,
} from "@/lib/settings-proposal/record";
import { proposalRequest } from "@/lib/settings-proposal/request";
import { validateProposed } from "@/lib/settings-proposal/validate";

export interface ProposalJobRun {
  component: Component;
  model: ModelAlias;
  maxBudgetUsd: number;
  /** The job's own id, known once the job has started; read when the record is written. */
  jobId: () => string;
  /** Settings already saved for other components, for the prompt; see `configuredSummary`. */
  configured?: string;
}

type Interpreted = {
  envelope: Envelope | null;
  origin: ProposalRecord["origin"];
  note: string | null;
};

/** The structured output, else a JSON block in the reply text, else nothing with a reason. */
export function interpretOutput(result: AgentRunResult): Interpreted {
  const direct = parseEnvelope(result.structuredOutput);
  if (direct.ok) return { envelope: direct.envelope, origin: "run", note: null };
  const fallback = parseEnvelope(extractJsonBlock(result.resultText ?? ""));
  if (fallback.ok) {
    return {
      envelope: fallback.envelope,
      origin: "text-fallback",
      note: "the answer did not pass the structured-output check; parsed from the reply text",
    };
  }
  const why = result.outcome === "success" ? direct.reason : `run ended ${result.outcome}`;
  return { envelope: null, origin: "none", note: why };
}

/** True when a repo lookup returned something; a refused or failed lookup counts as absent. */
async function found(lookup: Promise<unknown>): Promise<boolean> {
  try {
    return (await lookup) !== null;
  } catch {
    return false;
  }
}

/**
 * A repo-confined existence test for cross-checks: a listable directory, else a readable
 * file. A path that is neither (missing, outside the repo, under a regular file, or refused
 * by the confinement) is absent, so a bad path is a finding on the record, not a failed job.
 */
function existsIn(deps: HandlerDeps, cfg: TargetConfig): CheckIo["exists"] {
  return async (rel) =>
    (await found(deps.listDir(cfg.repoPath, rel))) ||
    (await found(deps.readRepoFile(cfg.repoPath, rel)));
}

async function writeProposalFile(
  deps: HandlerDeps,
  cfg: TargetConfig,
  name: ComponentName,
  file: string,
  content: string,
): Promise<void> {
  await deps.ensureRepoDir(cfg.studioPath, proposalDir(name));
  const rel = `${proposalDir(name)}/${file}`;
  await deps.assertNoSymlinkParts(cfg.studioPath, rel);
  await deps.writeRepoFile(cfg.studioPath, rel, content);
}

async function preserve(
  deps: HandlerDeps,
  cfg: TargetConfig,
  record: ProposalRecord,
  extra: { prompt: string; result: AgentRunResult; graph: CodeGraph },
): Promise<void> {
  const name = record.component as ComponentName;
  const calls = recordedCalls(extra.result)
    .map((call) => `${JSON.stringify(call)}\n`)
    .join("");
  await writeProposalFile(deps, cfg, name, "prompt.md", `${extra.prompt}\n`);
  const raw = extra.result.structuredOutput ?? null;
  await writeProposalFile(deps, cfg, name, "response.json", `${JSON.stringify(raw, null, 2)}\n`);
  await writeProposalFile(deps, cfg, name, "tool-calls.jsonl", calls);
  if (extra.graph.available) {
    await writeProposalFile(deps, cfg, name, "code-graph.txt", `${extra.graph.text}\n`);
  }
  const text = serializeRecord(record);
  await writeProposalFile(deps, cfg, name, "record.json", text);
  await deps.writeResultHash(cfg.id, hashKey(name), sha256(text));
}

async function graphFor(
  deps: HandlerDeps,
  cfg: TargetConfig,
  component: Component,
  emit: (message: string) => void,
): Promise<CodeGraph> {
  const ensured = await ensureCodeGraph(deps, cfg, emit);
  if (!ensured.ok) emit(`continuing without code graph context: ${ensured.reason}`);
  const graph = await codeGraphContext(deps, cfg, component.propose.codeGraphConcepts);
  emit(
    graph.available
      ? `code graph context: ${graph.text.length} characters${graph.reason ? ` (${graph.reason})` : ""}`
      : `code graph context unavailable: ${graph.reason ?? "unknown reason"}`,
  );
  return graph;
}

type Checked = Awaited<ReturnType<typeof validateProposed>>;

const EMPTY_CHECK: Checked = {
  settings: null,
  valid: false,
  errors: {},
  warnings: {},
  sources: {},
};
const EMPTY_NOTES = { observed: [], assumptions: [], open_questions: [] };

async function checkEnvelope(
  deps: HandlerDeps,
  cfg: TargetConfig,
  component: Component,
  envelope: Envelope | null,
): Promise<Checked | null> {
  if (envelope === null) return null;
  const io: CheckIo = { cfg, exists: existsIn(deps, cfg) };
  const name = component.name as ComponentName;
  return validateProposed(name, envelope.settings, io, component.propose.crossChecks);
}

type RecordInput = {
  name: ComponentName;
  jobId: string;
  capturedAt: string;
  revision: string | null;
  interpreted: Interpreted;
  checked: Checked | null;
  run: ProposalJobRun;
  result: AgentRunResult;
  graph: CodeGraph;
  prompt: string;
};

function recordOf(input: RecordInput): ProposalRecord {
  const { interpreted, result, graph, run } = input;
  const checked = input.checked ?? EMPTY_CHECK;
  const notes = interpreted.envelope ?? EMPTY_NOTES;
  return {
    component: input.name,
    job_id: input.jobId,
    captured_at: input.capturedAt,
    target_revision: input.revision,
    origin: interpreted.origin,
    settings: checked.settings,
    valid: checked.valid,
    errors: checked.errors,
    warnings: checked.warnings,
    sources: checked.sources as Record<string, "agent">,
    observed: notes.observed,
    assumptions: notes.assumptions,
    open_questions: notes.open_questions,
    note: interpreted.note,
    run: {
      model: run.model,
      models: result.models,
      cost_usd: result.costUsd,
      turns: result.turns,
      outcome: result.outcome,
      stream_path: result.streamPath,
    },
    code_graph: { available: graph.available, reason: graph.reason, chars: graph.text.length },
    prompt_chars: input.prompt.length,
  };
}

/**
 * Builds the proposal job. The record is preserved whatever the run's outcome; a run that
 * returned no usable settings leaves `settings: null` and says why.
 */
export function proposalJob(
  deps: HandlerDeps,
  cfg: TargetConfig,
  host: AgentHost,
  run: ProposalJobRun,
): JobFn {
  return async (emit, signal) => {
    await proposeOnce(deps, cfg, host, run, { emit, signal });
  };
}

/**
 * Runs one proposal end to end and returns its record: code graph, prompt, the Claude run,
 * validation and preservation. Shared by the single-component job and the automated build.
 */
export async function proposeOnce(
  deps: HandlerDeps,
  cfg: TargetConfig,
  host: AgentHost,
  run: ProposalJobRun,
  job: { emit: (message: string) => void; signal: AbortSignal },
): Promise<ProposalRecord> {
  const { emit, signal } = job;
  {
    const { component } = run;
    const name = component.name as ComponentName;
    const graph = await graphFor(deps, cfg, component, emit);
    const hints = graph.available ? { codeGraph: graph.text } : {};
    const configured = run.configured === undefined ? {} : { configured: run.configured };
    const prompt = proposalPrompt({ component, cfg, ...hints, ...configured }, "run");
    emit(`proposing ${component.title} settings with ${run.model}, budget $${run.maxBudgetUsd}`);
    const { model, maxBudgetUsd } = run;
    const request = proposalRequest(cfg, { component, prompt, model, maxBudgetUsd });
    const result = await host.run(request, { signal, onLine: progressFrom(emit) });
    emit(`run ended: ${result.outcome}, ${result.toolCalls.length} tool calls`);
    const interpreted = interpretOutput(result);
    const checked = await checkEnvelope(deps, cfg, component, interpreted.envelope);
    emit(statusLine(checked, interpreted.note));
    const record = recordOf({
      name,
      jobId: run.jobId(),
      capturedAt: deps.now().toISOString(),
      revision: await targetRevision(cfg.repoPath, deps.run),
      interpreted,
      checked,
      run,
      result,
      graph,
      prompt,
    });
    await preserve(deps, cfg, record, { prompt, result, graph });
    emit(`preserved at ${recordFile(name)}`);
    return record;
  }
}

function statusLine(checked: Checked | null, note: string | null): string {
  if (checked === null) return `no settings returned: ${note ?? "unknown reason"}`;
  const errors = Object.keys(checked.errors).length;
  const warnings = Object.keys(checked.warnings).length;
  if (errors > 0) return `${errors} field(s) need attention, ${warnings} warning(s)`;
  return `settings valid, ${warnings} warning(s)`;
}
