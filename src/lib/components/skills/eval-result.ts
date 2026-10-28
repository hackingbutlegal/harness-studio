import { z } from "zod";

import { NO_TRIGGER_CASE, TRIGGER_CASE } from "@/lib/components/skills/scaffold";

const graderSchema = z.looseObject({
  name: z.string(),
  passed: z.boolean(),
  explanation: z.string().optional(),
});

const runSchema = z.looseObject({
  score: z.number(),
  error: z.string().nullable(),
  graders: z.array(graderSchema),
});

const caseSchema = z.looseObject({
  name: z.string(),
  arms: z.looseObject({ with: z.array(runSchema) }),
  aggregates: z.looseObject({ score: z.number() }),
});

const resultSchema = z.looseObject({
  schemaVersion: z.literal(1),
  claudeVersion: z.string().optional(),
  costUsd: z.number(),
  partial: z.boolean(),
  partialReason: z.string().optional(),
  cases: z.array(caseSchema),
});

export type EvalResult = z.infer<typeof resultSchema>;
/** A parsed result, or why the text is not one. */
export type ParsedEval = { result: EvalResult } | { error: string };
type EvalCase = EvalResult["cases"][number];

/** A run error that only says the case used all its turns; the graders still scored it. */
const MAX_TURNS_ERROR = /maximum number of turns/i;

/**
 * Parses the `--json` document of `claude plugin eval` (schemaVersion 1; unknown fields are
 * ignored, as the docs ask).
 *
 * Returns:
 *   `{ result }`, or `{ error }` naming what is wrong with the text.
 */
export function parseEvalResult(text: string): ParsedEval {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { error: `not JSON (${message})` };
  }
  const parsed = resultSchema.safeParse(raw);
  return parsed.success ? { result: parsed.data } : { error: z.prettifyError(parsed.error) };
}

export type Verdict = {
  state: "established" | "failed" | "blocked" | "not-established";
  /** One sentence naming which case went wrong, or why nothing was observed. */
  reason: string | null;
};

/** The first run error that is not a spent turn budget; it means the case was not observed. */
function runFailure(testCase: EvalCase): string | undefined {
  for (const run of testCase.arms.with) {
    if (run.error !== null && !MAX_TURNS_ERROR.test(run.error)) return run.error;
  }
  return undefined;
}

function caseByName(result: EvalResult, name: string): EvalCase | undefined {
  return result.cases.find((c) => c.name === name);
}

function scoreProblems(trigger: EvalCase, quiet: EvalCase): string[] {
  const problems: string[] = [];
  if (trigger.aggregates.score < 1) {
    problems.push(`the skill did not trigger on the ${TRIGGER_CASE} request`);
  }
  if (quiet.aggregates.score < 1) {
    problems.push(`the skill fired on the unrelated ${NO_TRIGGER_CASE} request`);
  }
  return problems;
}

/**
 * Decides the component state from a complete, non-partial eval result.
 *
 * `established` needs both cases at a score of 1: the Skill tool fired on the request meant
 * to trigger it and not on the unrelated one. A case that scored below 1 because a run
 * errored for another reason was not observed, so it is `blocked`, not `failed`.
 */
export function judgeCases(result: EvalResult): Verdict {
  const trigger = caseByName(result, TRIGGER_CASE);
  const quiet = caseByName(result, NO_TRIGGER_CASE);
  if (trigger === undefined || quiet === undefined) {
    return {
      state: "not-established",
      reason: `the result lacks the ${TRIGGER_CASE} or ${NO_TRIGGER_CASE} case`,
    };
  }
  const problems = scoreProblems(trigger, quiet);
  if (problems.length === 0) return { state: "established", reason: null };
  const errored = runFailure(trigger) ?? runFailure(quiet);
  if (errored !== undefined) return { state: "blocked", reason: `a case run errored: ${errored}` };
  return { state: "failed", reason: problems.join("; ") };
}

/** One line per case: score and what each grader said. */
export function caseLines(result: EvalResult): string[] {
  return result.cases.map((c) => {
    const graders = c.arms.with.flatMap((run) => run.graders);
    const said = graders.map((g) => `${g.name} ${g.passed ? "passed" : "failed"}`);
    return `case ${c.name}: score ${c.aggregates.score}; ${said.join(", ") || "no graders ran"}`;
  });
}
