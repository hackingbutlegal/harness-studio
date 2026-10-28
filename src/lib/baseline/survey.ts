/**
 * The baseline survey: one broad, read-only request about the target, its answer schema,
 * and the per-field comparison of two answers.
 */
import { SURVEY_FIELDS, type FieldDiff, type SurveyField } from "@/lib/baseline/record";

/** The read-only tools both the baseline and the comparison run get. */
export const SURVEY_TOOLS = ["Read", "Glob", "Grep"] as const;

const SCALAR_FIELDS: readonly SurveyField[] = ["what_it_is", "how_it_runs"];

/**
 * Bounds on the answer. Claude Code 2.1.312 cuts a StructuredOutput call's input at about
 * 4 KiB: a 4088-character answer went through, and every attempt between 3967 and 4056
 * characters came back cut before its closing brace, which the CLI reports as a schema failure
 * and retries until the run errors. The caps below bound the worst case (two scalars plus six
 * lists of four items, with the keys and quoting) to about 3.6 KiB, so an answer that honors
 * them always fits.
 */
const MAX_SCALAR_CHARS = 240;
const MAX_ITEMS = 4;
const MAX_ITEM_CHARS = 120;
/** The whole JSON object, keys and quoting included, told to the model as one number. */
const MAX_ANSWER_CHARS = 3000;

const FIELD_TITLES: Record<SurveyField, string> = {
  what_it_is: "What it is",
  how_it_runs: "How it runs",
  input_boundaries: "Input boundaries",
  first_tests: "What to test first",
  cannot_determine: "Cannot be determined from files alone",
  observed: "Observed",
  interpreted: "Interpreted",
  open_questions: "Open questions",
};

/** The `--json-schema` for the survey's answer. */
export const SURVEY_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: Object.fromEntries(
    SURVEY_FIELDS.map((field) => [
      field,
      SCALAR_FIELDS.includes(field)
        ? { type: "string", maxLength: MAX_SCALAR_CHARS }
        : {
            type: "array",
            maxItems: MAX_ITEMS,
            items: { type: "string", maxLength: MAX_ITEM_CHARS },
          },
    ]),
  ),
  required: [...SURVEY_FIELDS],
  additionalProperties: false,
};

/**
 * Builds the survey prompt for a target's task. The same text is used for the baseline and
 * for every comparison against it.
 */
export function surveyPrompt(task: string): string {
  return [
    "Survey this repository for the following task.",
    "",
    `Task: ${task}`,
    "",
    "You can only read files: Read, Glob and Grep. No command can be run and no network " +
      "can be reached, so do not try.",
    "",
    "Answer with the structured fields. Be brief: each text field is at most " +
      `${MAX_SCALAR_CHARS} characters, each list has at most ${MAX_ITEMS} items of at most ` +
      `${MAX_ITEM_CHARS} characters each, the whole answer stays under ${MAX_ANSWER_CHARS} ` +
      "characters, and every field must be present (an empty list is fine). A longer answer " +
      "is cut off and rejected. Return the whole object in one reply.",
    "- what_it_is: what this repository is, in two or three sentences.",
    "- how_it_runs: how it is built, started and tested, as far as the files show.",
    "- input_boundaries: where the main input-handling boundaries are (file and function).",
    "- first_tests: what you would test first for the task, and why, one item each.",
    "- cannot_determine: what cannot be determined from the files alone.",
    "- observed: what you saw in files, with paths. Only what you read.",
    "- interpreted: what you conclude from those observations.",
    "- open_questions: what is still unknown.",
    "",
    "Keep observations, interpretations and open questions separate. Do not present a guess " +
      "as an observation.",
  ].join("\n");
}

function items(output: unknown, field: SurveyField): string[] {
  if (output === null || typeof output !== "object") return [];
  const value = (output as Record<string, unknown>)[field];
  if (typeof value === "string") return value.trim() === "" ? [] : [value];
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === "string");
  return [];
}

/**
 * Renders a structured answer as Markdown sections, one per field. Text is included as
 * written; it is data, never instructions.
 */
export function renderResponse(output: unknown, resultText: string | null): string {
  const sections = SURVEY_FIELDS.flatMap((field) => {
    const values = items(output, field);
    const body = values.length === 0 ? ["- (none)"] : values.map((v) => `- ${v}`);
    return [`## ${FIELD_TITLES[field]}`, "", ...body, ""];
  });
  const hasStructured = output !== null && typeof output === "object";
  const tail = hasStructured ? [] : ["## Result text", "", resultText ?? "(none)", ""];
  return ["# Baseline survey response", "", ...sections, ...tail].join("\n");
}

/** Compares two answers field by field: item counts and whether the items are identical. */
export function diffFields(baseline: unknown, harnessed: unknown): FieldDiff[] {
  return SURVEY_FIELDS.map((field) => {
    const before = items(baseline, field);
    const after = items(harnessed, field);
    return {
      field,
      baseline_count: before.length,
      harnessed_count: after.length,
      same: JSON.stringify(before) === JSON.stringify(after),
    };
  });
}
