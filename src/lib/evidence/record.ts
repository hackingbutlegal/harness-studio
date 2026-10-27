import { mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const COMPONENT_STATES = [
  "established",
  "blocked",
  "failed",
  "not-established",
  "not-needed",
] as const;

export type ComponentState = (typeof COMPONENT_STATES)[number];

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

function bulletList(items: string[]): string {
  if (items.length === 0) {
    return "- (none)";
  }
  return items.map((item) => `- ${item.replace(/\r?\n/g, " ")}`).join("\n");
}

/** Renders the labeled evidence sections. Item text is included verbatim, never interpreted. */
export function renderEvidenceMarkdown(
  r: Pick<
    ResultRecord,
    "component" | "observed" | "interpreted" | "openQuestions" | "limit" | "targetRevision"
  >,
): string {
  return [
    `# ${r.component}`,
    "",
    `target_revision: ${r.targetRevision}`,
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
    r.limit,
    "",
  ].join("\n");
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
  const dir = join(workDir, "results");
  const path = join(dir, `${r.component}.json`);
  await mkdir(dir, { recursive: true });
  const tmpPath = `${path}.tmp`;
  await writeFile(tmpPath, `${JSON.stringify(r, null, 2)}\n`, "utf8");
  await rename(tmpPath, path);
  return path;
}
