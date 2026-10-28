import { SEED_EVIDENCE, SEED_THREAD, type Settings } from "@/lib/components/memory/settings";

const REOPEN_CONDITION =
  "Reopen when the target revision changes or a new observation contradicts the assessment.";

/** The book's thread template, filled from the settings. */
export function threadIndex(settings: Settings): string {
  return [
    "---",
    `id: ${SEED_THREAD}`,
    "status: active",
    "---",
    "",
    `# Thread ${SEED_THREAD}`,
    "",
    "## Question",
    "",
    settings.question.trim(),
    "",
    "## Current assessment",
    "",
    settings.assessment.trim(),
    "",
    "## Evidence",
    "",
    `- [${SEED_EVIDENCE}: first check](evidence/${SEED_EVIDENCE}.md)`,
    "",
    "## Next action",
    "",
    settings.nextAction.trim(),
    "",
    "## Reopen condition",
    "",
    REOPEN_CONDITION,
    "",
  ].join("\n");
}

/** The book's evidence template: each section holds one line saying what belongs there. */
export function evidenceRecord(): string {
  return [
    "---",
    `id: ${SEED_EVIDENCE}`,
    `thread: ${SEED_THREAD}`,
    "target_revision: fill in at test time",
    "configuration: local-test",
    "---",
    "",
    "# First check",
    "",
    "## Conditions",
    "",
    "List the target and its revision, the configuration, the actor and any seeded data.",
    "",
    "## Request",
    "",
    "Paste the one request that was sent, with credentials redacted.",
    "",
    "## Observed response",
    "",
    "Paste the response exactly as received.",
    "",
    "## Target-state check",
    "",
    "Describe the separate check of the target's state and what it showed.",
    "",
    "## Limit",
    "",
    "State in one sentence what this record does not show.",
    "",
  ].join("\n");
}

/** What an existing thread file says about itself, for its row in the thread index. */
export type ThreadFacts = { status: string; question: string; nextAction: string };

function firstLineUnder(content: string, heading: string): string | undefined {
  const lines = content.split("\n");
  const start = lines.findIndex((line) => line.trim() === `## ${heading}`);
  if (start === -1) return undefined;
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith("## ")) return undefined;
    if (line.trim() !== "") return line.trim();
  }
  return undefined;
}

function frontmatterStatus(content: string): string | undefined {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content);
  const status = match?.[1] === undefined ? null : /^status:\s*(\S+)\s*$/m.exec(match[1]);
  return status?.[1];
}

/** Reads status, question and next action from a thread file, falling back to `seed`. */
export function threadFacts(content: string, seed: ThreadFacts): ThreadFacts {
  return {
    status: frontmatterStatus(content) ?? seed.status,
    question: firstLineUnder(content, "Question") ?? seed.question,
    nextAction: firstLineUnder(content, "Next action") ?? seed.nextAction,
  };
}

const HEADER = [
  "# Thread index",
  "",
  "This file is the discovery point for research threads: read it before starting work, open",
  "only the threads that bear on the task, and follow their evidence links before re-testing.",
  "",
  "| id | status | question | next action | path |",
  "| --- | --- | --- | --- | --- |",
];

function cell(text: string): string {
  return text.replace(/\s+/g, " ").trim().replaceAll("|", "\\|");
}

/** One table row of the thread index. */
export function indexRow(id: string, facts: ThreadFacts, path: string): string {
  const cells = [id, facts.status, facts.question, facts.nextAction, path].map(cell);
  return `| ${cells.join(" | ")} |`;
}

/** A row of the thread index as found on disk: its id, its path and the verbatim line. */
export type IndexRow = { id: string; path: string; line: string };

function splitCells(line: string): string[] {
  const cells = line
    .trim()
    .split(/(?<!\\)\|/)
    .map((c) => c.trim());
  return cells.slice(1, -1);
}

/** Parses the thread rows of an index table; the header and separator rows are skipped. */
export function parseIndexRows(content: string): IndexRow[] {
  const rows: IndexRow[] = [];
  for (const line of content.split("\n")) {
    if (!line.startsWith("|")) continue;
    const [id, , , , path, ...rest] = splitCells(line);
    if (id === undefined || path === undefined || rest.length > 0) continue;
    if (!/^thr-[A-Za-z0-9-]+$/.test(id)) continue;
    rows.push({ id, path: path.replaceAll("`", ""), line });
  }
  return rows;
}

/** Renders the thread index from its table rows. */
export function renderIndex(rows: string[]): string {
  return [...HEADER, ...rows, ""].join("\n");
}
