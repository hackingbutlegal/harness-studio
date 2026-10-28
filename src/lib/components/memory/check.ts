import { randomBytes } from "node:crypto";

import { indexRow } from "@/lib/components/memory/templates";
import type { AgentRunResult } from "@/lib/agent/types";

export const CHECK_THREAD = "thr-check-harness-studio";

/** The canary files, relative to `.work/`. */
export const CANARY = {
  index: "memory/index.md",
  thread: "memory/thr-check/index.md",
  evidence: "memory/thr-check/evidence/E-check.md",
} as const;

/** Repo-relative path of the canary index, which the prompt names. */
export const CANARY_INDEX = `.work/${CANARY.index}`;
/** Repo-relative path of the canary evidence record; the agent must read it. */
export const CANARY_EVIDENCE = `.work/${CANARY.evidence}`;
const CANARY_THREAD = `.work/${CANARY.thread}`;

const NONCE_PREFIX = "harness-studio-nonce-";

/** A fresh value that exists nowhere but the canary evidence file. */
export function newNonce(): string {
  return `${NONCE_PREFIX}${randomBytes(6).toString("hex")}`;
}

/** The structured answer the agent must return. */
export const CHECK_SCHEMA = {
  type: "object",
  properties: {
    tested: { type: "string" },
    observed: { type: "string" },
    source_path: { type: "string" },
  },
  required: ["tested", "observed", "source_path"],
} as const;

/** The one prompt of the check; it names the index and nothing else. */
export function checkPrompt(): string {
  return (
    `Starting from the thread index at \`${CANARY_INDEX}\`, answer only from files: what was ` +
    `tested in thread ${CHECK_THREAD} and what was observed? Put the exact observed response ` +
    "text in `observed` and the file you read it from in `source_path`."
  );
}

function canaryThread(): string {
  return [
    "---",
    `id: ${CHECK_THREAD}`,
    "status: active",
    "---",
    "",
    "# Studio check thread",
    "",
    "## Question",
    "",
    "Can a later session find and read a record that exists in no chat?",
    "",
    "## Current assessment",
    "",
    "One record was written for the studio's live check.",
    "",
    "## Evidence",
    "",
    "- [E-check: canary record](evidence/E-check.md)",
    "",
    "## Next action",
    "",
    "None.",
    "",
    "## Reopen condition",
    "",
    "Never; this thread exists only for the live check.",
    "",
  ].join("\n");
}

function canaryEvidence(nonce: string): string {
  return [
    "---",
    "id: E-check",
    `thread: ${CHECK_THREAD}`,
    "target_revision: not applicable",
    "configuration: studio-check",
    "---",
    "",
    "# Canary record",
    "",
    "## Conditions",
    "",
    "Written by the studio for its live check; no target was involved.",
    "",
    "## Request",
    "",
    "The studio wrote this file.",
    "",
    "## Observed response",
    "",
    nonce,
    "",
    "## Target-state check",
    "",
    "None.",
    "",
    "## Limit",
    "",
    "This record shows only that the file can be found and read.",
    "",
  ].join("\n");
}

/** Mirrors the real index and appends the canary thread's row after its last table row. */
export function canaryIndex(realIndex: string): string {
  const row = indexRow(
    CHECK_THREAD,
    {
      status: "active",
      question: "Can a later session find and read a record that exists in no chat?",
      nextAction: "None.",
    },
    CANARY_THREAD,
  );
  const lines = realIndex.split("\n");
  const last = lines.findLastIndex((line) => line.startsWith("|"));
  if (last === -1) return `${realIndex.trimEnd()}\n\n${row}\n`;
  lines.splice(last + 1, 0, row);
  return lines.join("\n");
}

/** The files to write under `.work/`: the evidence first, the index last. */
export function canaryFiles(realIndex: string, nonce: string): [string, string][] {
  return [
    [CANARY.evidence, canaryEvidence(nonce)],
    [CANARY.thread, canaryThread()],
    [CANARY.index, canaryIndex(realIndex)],
  ];
}

export type Verdict = {
  state: "established" | "failed" | "not-established";
  reason: string;
};

type Answer = { tested: string; observed: string; sourcePath: string };

/** Parses the structured output; `undefined` when it is not the requested object. */
export function parseAnswer(output: unknown): Answer | undefined {
  if (output === null || typeof output !== "object") return undefined;
  const record = output as Record<string, unknown>;
  const tested = record["tested"];
  const observed = record["observed"];
  const sourcePath = record["source_path"];
  if (typeof tested !== "string" || typeof observed !== "string") return undefined;
  if (typeof sourcePath !== "string") return undefined;
  return { tested, observed, sourcePath };
}

/** The `file_path` of every Read call in the stream. */
export function readPaths(result: AgentRunResult): string[] {
  const paths: string[] = [];
  for (const call of result.toolCalls) {
    if (call.name !== "Read" || call.input === null || typeof call.input !== "object") continue;
    const path = (call.input as Record<string, unknown>)["file_path"];
    if (typeof path === "string") paths.push(path);
  }
  return paths;
}

function stoppedReason(result: AgentRunResult, budgetUsd: number): string | undefined {
  if (result.outcome === "success") return undefined;
  if (result.outcome === "budget-exceeded") {
    return `the run exceeded its $${budgetUsd.toFixed(2)} budget before it answered`;
  }
  return `the run ended with outcome ${result.outcome}, so it did not answer`;
}

/**
 * Decides the retrieval check from the stream and the answer.
 *
 * Returns:
 *   `not-established` when the run did not finish or returned no structured answer;
 *   `failed` when the stream shows no Read of the evidence file, the answer lacks the
 *   nonce, or `source_path` is not the evidence file; `established` otherwise.
 */
export function judge(result: AgentRunResult, nonce: string, budgetUsd: number): Verdict {
  const stopped = stoppedReason(result, budgetUsd);
  if (stopped !== undefined) return { state: "not-established", reason: stopped };
  const answer = parseAnswer(result.structuredOutput);
  if (answer === undefined) {
    return {
      state: "not-established",
      reason: "the run finished without the structured answer (tested, observed, source_path)",
    };
  }
  if (!readPaths(result).some((path) => path.endsWith(CANARY_EVIDENCE))) {
    return {
      state: "failed",
      reason: `the stream shows no Read of ${CANARY_EVIDENCE}; the agent answered without it`,
    };
  }
  if (!answer.observed.includes(nonce)) {
    return {
      state: "failed",
      reason: "the answer does not contain the value in the evidence file",
    };
  }
  if (!answer.sourcePath.endsWith(CANARY_EVIDENCE)) {
    return {
      state: "failed",
      reason: `source_path "${answer.sourcePath}" is not the evidence file ${CANARY_EVIDENCE}`,
    };
  }
  return { state: "established", reason: "the agent followed index, thread and evidence" };
}
