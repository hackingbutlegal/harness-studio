import { FACT_JSON } from "@/lib/components/external-integrations/generate";
import type { Assessment } from "@/lib/components/external-integrations/github";
import { oneLine } from "@/lib/components/external-integrations/script";

const MS_PER_HOUR = 3_600_000;

/** One fetch that got an HTTP response, as the fact record stores it. */
export type FactInput = {
  question: string;
  url: string;
  status: number;
  retrievedAt: string;
  /** `full_name` then the required fields, in record order. */
  fieldNames: string[];
  assessment: Assessment;
};

function shown(assessment: Assessment, name: string): string {
  const field = assessment.fields.find((f) => f.name === name);
  return field === undefined ? "(missing)" : JSON.stringify(field.value);
}

/**
 * Renders the fact record as JSON: question, source_url, http_status, retrieved_at, the
 * fields found, the fields missing, and the blocker (null when the fact is usable).
 */
export function factJson(input: FactInput): string {
  const { assessment } = input;
  const record = {
    question: input.question,
    source_url: input.url,
    http_status: input.status,
    retrieved_at: input.retrievedAt,
    fields: Object.fromEntries(assessment.fields.map((f) => [f.name, f.value])),
    missing_fields: assessment.missing,
    blocker: assessment.blocker?.what ?? null,
  };
  return `${JSON.stringify(record, null, 2)}\n`;
}

/** Renders the fact record as markdown, starting with the question, like the script's. */
export function factMarkdown(input: FactInput): string {
  const { assessment } = input;
  return [
    `Question: ${oneLine(input.question)}`,
    "",
    `- source_url: ${input.url}`,
    `- http_status: ${input.status}`,
    `- retrieved_at: ${input.retrievedAt}`,
    ...input.fieldNames.map((name) => `- ${name}: ${shown(assessment, name)}`),
    `- blocker: ${assessment.blocker === undefined ? "(none)" : oneLine(assessment.blocker.what)}`,
    "",
  ].join("\n");
}

function retrievedAt(content: string): number | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return undefined;
  }
  if (parsed === null || typeof parsed !== "object" || !Object.hasOwn(parsed, "retrieved_at")) {
    return undefined;
  }
  const value = (parsed as Record<string, unknown>)["retrieved_at"];
  const time = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isFinite(time) ? time : undefined;
}

/**
 * Describes the record a previous evaluation saved, by age only; the fresh fetch decides
 * the state.
 *
 * Args:
 *   content: The previous `github-repo.json`, or `null` when there is none.
 *   now: The current time.
 *   staleAfterHours: Age beyond which the record is stale, not current.
 *
 * Returns:
 *   One observed line. A record older than `staleAfterHours` is marked "stale, not current".
 */
export function previousRecordLine(
  content: string | null,
  now: Date,
  staleAfterHours: number,
): string {
  if (content === null) return `no previous record at ${FACT_JSON}`;
  const time = retrievedAt(content);
  if (time === undefined) {
    return `previous record at ${FACT_JSON} has no readable retrieved_at; its age is unknown`;
  }
  const at = new Date(time).toISOString();
  const hours = (now.getTime() - time) / MS_PER_HOUR;
  const prefix = `previous record at ${FACT_JSON}: retrieved_at ${at}`;
  if (hours < 0) return `${prefix} is later than now; its age is unknown`;
  const age = `${hours.toFixed(1)} h old`;
  if (hours > staleAfterHours) {
    return `${prefix}, ${age}: stale, not current (older than ${staleAfterHours} h)`;
  }
  return `${prefix}, ${age}: within ${staleAfterHours} h`;
}
