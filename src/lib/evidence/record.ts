import { join } from "node:path";

import { z } from "zod";

import { COMPONENT_STATES, type ComponentState } from "@/lib/evidence/states";
import { writeFileAtomic } from "@/lib/fs/atomic";

export { COMPONENT_STATES, type ComponentState };

export interface ResultRecord {
  component: string;
  state: ComponentState;
  observed: string[];
  interpreted: string[];
  openQuestions: string[];
  limit: string;
  evidencePaths: string[];
  gap: string | null;
  ranAt: string;
  targetRevision: string;
}

const COMPONENT_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

const resultRecordSchema = z.object({
  component: z.string().regex(COMPONENT_PATTERN),
  state: z.enum(COMPONENT_STATES),
  observed: z.array(z.string()),
  interpreted: z.array(z.string()),
  openQuestions: z.array(z.string()),
  limit: z.string(),
  evidencePaths: z.array(z.string()),
  gap: z.string().nullable(),
  ranAt: z.string(),
  targetRevision: z.string(),
});

/**
 * Validates a result record read back from `.work/results/`, which the target can rewrite.
 *
 * Returns:
 *   The record, or an error message naming each failing field.
 */
export function parseResultRecord(raw: unknown): ResultRecord | { error: string } {
  const parsed = resultRecordSchema.safeParse(raw);
  return parsed.success ? parsed.data : { error: z.prettifyError(parsed.error) };
}

const LINE_TERMINATORS = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/g;

/** Replaces every line terminator with a space, so untrusted text stays on one line. */
export function oneLine(text: string): string {
  return text.replace(LINE_TERMINATORS, " ");
}

function bulletList(items: string[]): string {
  if (items.length === 0) {
    return "- (none)";
  }
  return items.map((item) => `- ${oneLine(item)}`).join("\n");
}

/** Renders the labeled evidence sections. Item text is included verbatim, never interpreted. */
export function renderEvidenceMarkdown(
  r: Pick<
    ResultRecord,
    "component" | "observed" | "interpreted" | "openQuestions" | "limit" | "targetRevision"
  >,
): string {
  return [
    `# ${oneLine(r.component)}`,
    "",
    `target_revision: ${oneLine(r.targetRevision)}`,
    "",
    "## Observed",
    bulletList(r.observed),
    "",
    "## Interpreted",
    bulletList(r.interpreted),
    "",
    "## Open questions",
    bulletList(r.openQuestions),
    "",
    "## Limit",
    oneLine(r.limit),
    "",
  ].join("\n");
}

/** The exact text `writeResult` writes, so its hash can be recorded and checked. */
export function serializeResult(r: ResultRecord): string {
  return `${JSON.stringify(r, null, 2)}\n`;
}

/**
 * Writes `<workDir>/results/<component>.json` atomically and returns its path.
 *
 * Throws:
 *   Error naming the component if it is not a slug, which keeps the path inside `results/`.
 */
export async function writeResult(workDir: string, r: ResultRecord): Promise<string> {
  if (!COMPONENT_PATTERN.test(r.component)) {
    throw new Error(
      `Invalid component ${JSON.stringify(r.component)}: expected lowercase letters, digits or -`,
    );
  }
  if (!COMPONENT_STATES.includes(r.state)) {
    throw new Error(
      `Invalid state ${JSON.stringify(r.state)} for component ${r.component}: ` +
        `expected one of ${COMPONENT_STATES.join(", ")}`,
    );
  }
  const path = join(workDir, "results", `${r.component}.json`);
  await writeFileAtomic(path, serializeResult(r));
  return path;
}
