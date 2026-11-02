import { isScanRoot } from "@/lib/components/deterministic-tools/config";
import {
  memoryPaths,
  NAME,
  readSettings,
  SEED_THREAD,
  type Settings,
} from "@/lib/components/memory/settings";
import {
  evidenceRecord,
  indexRow,
  parseIndexRows,
  renderIndex,
  threadFacts,
  threadIndex,
  type IndexRow,
  type ThreadFacts,
} from "@/lib/components/memory/templates";
import type { GenCtx } from "@/lib/components/types";
import { planChanges, type GenerationPlan } from "@/lib/generation/apply";
import type { FileChange } from "@/lib/generation/diff";
import { hasMarkerBlock, upsertMarkerBlock } from "@/lib/generation/markers";
import { notConfigured } from "@/lib/components/not-configured";

const NOT_CONFIGURED = notConfigured(NAME);

/** The Memory section for the target's agent instruction file, without the markers. */
export function instructionBody(settings: Settings): string {
  const { index } = memoryPaths(settings.threadsDir);
  const dir = settings.threadsDir;
  return [
    "## Memory",
    "",
    `Research state lives in files under \`${dir}/\`, not in the chat. A session's chat ends`,
    "with the session; the files do not.",
    "",
    "### Discovery",
    "",
    `- Before starting, read \`${index}\`. It lists every thread with its status, question`,
    "  and next action.",
    "- Open only the threads that bear on the task. Follow a thread's evidence links before",
    "  re-testing anything it already covers.",
    "- When you finish, update the thread's row in the index (status, next action) and add a",
    "  row for any new thread.",
    "",
    "### Preservation",
    "",
    `- Write one evidence record per atomic check as \`${dir}/<thread>/evidence/E-NNN.md\`,`,
    "  in the shape of `E-001.md`: Conditions, Request, Observed response, Target-state check,",
    "  Limit.",
    "- Put the `target_revision` and the `configuration` in the frontmatter. A record without",
    "  them cannot be compared with a later test.",
    "- Preserve only the atomic re-test, not every request. If a hundred requests ran and one",
    "  produced the result, reset the environment, repeat that one under the same conditions,",
    "  and record the repeat.",
    "- The thread's index holds the current assessment and one next action, and links the",
    "  evidence behind them. Change the assessment without editing the evidence records.",
    "- Keep each index row to one line. Detail belongs in the thread and its records, not in",
    "  the index, which every session reads first.",
    "- Do not record what the repo already says: its structure, its code, its history. Record",
    "  what was tested, what was observed and what remains open; that is what a later session",
    "  cannot derive.",
    "",
    "### Retrieval",
    "",
    '- To answer "what was tested" or "what happened", read the thread index and its evidence',
    "  records and answer from them. Cite the path of each record you rely on.",
    "- A record is true of the conditions it states and no more. Compare its `target_revision`",
    "  with the current target before relying on it.",
    "",
    "### What the live check proves",
    "",
    "The studio gives a fresh agent a copy of the index with one extra thread whose evidence",
    "holds a random value that appears nowhere else, and asks what was observed. It passes",
    "only if the agent's stream shows it read that evidence file and reported the value. It",
    "does not prove that an agent follows the pointer unprompted in a real session.",
  ].join("\n");
}

async function keptRows(ctx: GenCtx, rows: IndexRow[]): Promise<IndexRow[]> {
  const kept: IndexRow[] = [];
  for (const row of rows) {
    const exists = isScanRoot(row.path) && (await ctx.readFile(row.path)) !== null;
    if (row.id === SEED_THREAD || exists) kept.push(row);
  }
  return kept;
}

function seedFacts(settings: Settings): ThreadFacts {
  return { status: "active", question: settings.question, nextAction: settings.nextAction };
}

async function indexContent(
  ctx: GenCtx,
  settings: Settings,
  existing: string | null,
  thread: string,
): Promise<string> {
  const found = parseIndexRows(existing ?? "");
  const lines = (await keptRows(ctx, found)).map((row) => row.line);
  if (!found.some((row) => row.id === SEED_THREAD)) {
    const facts = threadFacts(thread, seedFacts(settings));
    lines.unshift(indexRow(SEED_THREAD, facts, memoryPaths(settings.threadsDir).thread));
  }
  return renderIndex(lines);
}

/**
 * Builds the file changes: the marker block, the thread index, and the seed thread and
 * evidence record. An existing thread or evidence file is left exactly as it is, and the
 * index keeps the rows of threads whose files still exist.
 */
export async function buildChanges(ctx: GenCtx, settings: Settings): Promise<FileChange[]> {
  const paths = memoryPaths(settings.threadsDir);
  const instructionPath = ctx.cfg.agentInstructionFile;
  const instructionBefore = await ctx.readFile(instructionPath);
  const indexBefore = await ctx.readFile(paths.index);
  const threadBefore = await ctx.readFile(paths.thread);
  const evidenceBefore = await ctx.readFile(paths.evidence);
  const thread = threadBefore ?? threadIndex(settings);
  return [
    {
      path: instructionPath,
      before: instructionBefore,
      after: upsertMarkerBlock(instructionBefore ?? "", NAME, instructionBody(settings)),
    },
    {
      path: paths.index,
      before: indexBefore,
      after: await indexContent(ctx, settings, indexBefore, thread),
    },
    { path: paths.thread, before: threadBefore, after: thread },
    { path: paths.evidence, before: evidenceBefore, after: evidenceBefore ?? evidenceRecord() },
  ];
}

/** Plans the Memory files; writes nothing. */
export async function planMemory(ctx: GenCtx, settings: Settings): Promise<GenerationPlan> {
  return planChanges(await buildChanges(ctx, settings));
}

function markerProblem(content: string | null): string | undefined {
  try {
    if (content !== null && hasMarkerBlock(content, NAME)) return undefined;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return `${message}; fix the markers by hand`;
  }
  return `no ${NAME} marker block`;
}

/**
 * Lists what `plan` would write that the repo lacks: the config entry, the marker block, the
 * index, the seed thread and its evidence record. Reads files only.
 */
export async function missingParts(ctx: GenCtx): Promise<string[]> {
  const settings = readSettings(ctx.cfg);
  if (settings === undefined) return [NOT_CONFIGURED];
  const parts: string[] = [];
  const instructionFile = ctx.cfg.agentInstructionFile;
  const problem = markerProblem(await ctx.readFile(instructionFile));
  if (problem !== undefined) parts.push(`${instructionFile} (${problem})`);
  const paths = memoryPaths(settings.threadsDir);
  for (const path of [paths.index, paths.thread, paths.evidence]) {
    if ((await ctx.readFile(path)) === null) parts.push(path);
  }
  return parts;
}
