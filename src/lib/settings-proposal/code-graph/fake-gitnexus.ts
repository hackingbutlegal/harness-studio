/**
 * Test double for the gitnexus CLI at the process boundary: a `Runner` that answers `git` for
 * real and plays `analyze` and `query` without the package.
 *
 * `analyze` mimics the most intrusive behaviour seen in the tool (gitnexus 1.4): it writes
 * `.gitnexus/meta.json`, appends `.gitnexus` to the root `.gitignore`, and creates or appends
 * a marked section in `CLAUDE.md` and `AGENTS.md`. The app must undo all of that.
 */
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { defaultRunner, type RunOptions, type RunResult, type Runner } from "@/lib/evidence/git";

export interface Spawn {
  cmd: string;
  args: string[];
  opts: RunOptions | undefined;
}

export interface FakeGitnexusOptions {
  /** What `analyze` answers after writing its files; exit 0 when omitted. */
  analyze?: RunResult;
  /** What `query` answers for a concept; exit 127 when omitted. */
  query?: (concept: string) => RunResult;
  /** False leaves no index record behind, as a crashed run would. */
  writeMeta?: boolean;
  stats?: { nodes: number; processes: number };
  /** `analyze` waits for this before it writes anything, to hold a job open. */
  gate?: Promise<void>;
}

export interface FakeGitnexus {
  /** Every spawn that was not `git`, in order. */
  spawns: Spawn[];
  run: Runner;
}

export const GITNEXUS_SECTION =
  "\n<!-- gitnexus:start -->\nGitNexus notes for agents.\n<!-- gitnexus:end -->\n";

const DEFAULT_STATS = { nodes: 10, processes: 2 };

async function headOf(repo: string): Promise<string> {
  const result = await defaultRunner("git", ["-C", repo, "rev-parse", "HEAD"]);
  return result.code === 0 ? result.stdout.trim() : "";
}

/** Writes `.gitnexus/meta.json` the way gitnexus does, naming `lastCommit` (HEAD by default). */
export async function writeFakeIndex(
  repo: string,
  stats: { nodes: number; processes: number } = DEFAULT_STATS,
  lastCommit?: string,
): Promise<void> {
  await mkdir(join(repo, ".gitnexus"), { recursive: true });
  const meta = {
    repoPath: repo,
    lastCommit: lastCommit ?? (await headOf(repo)),
    indexedAt: "2026-10-28T12:00:00.000Z",
    stats: { files: 3, nodes: stats.nodes, edges: 14, communities: 1, processes: stats.processes },
  };
  await writeFile(join(repo, ".gitnexus", "meta.json"), JSON.stringify(meta, null, 2), "utf8");
}

async function mimicAnalyze(repo: string, opts: FakeGitnexusOptions): Promise<void> {
  await appendFile(join(repo, ".gitignore"), ".gitnexus\n", "utf8");
  await appendFile(join(repo, "CLAUDE.md"), GITNEXUS_SECTION, "utf8");
  await appendFile(join(repo, "AGENTS.md"), GITNEXUS_SECTION, "utf8");
  if (opts.writeMeta !== false) await writeFakeIndex(repo, opts.stats);
}

function absent(cmd: string): RunResult {
  return { code: 127, stdout: "", stderr: `${cmd}: not available in this test` };
}

/**
 * Builds the double.
 *
 * Returns:
 *   `run` to inject as `HandlerDeps.run`, and `spawns`, which records every non-git call
 *   so a test can assert what was (not) spawned.
 */
async function playAnalyze(repo: string, opts: FakeGitnexusOptions): Promise<RunResult> {
  await opts.gate;
  await mimicAnalyze(repo, opts);
  return opts.analyze ?? { code: 0, stdout: "Repository indexed successfully\n", stderr: "" };
}

function playQuery(concept: string, opts: FakeGitnexusOptions): RunResult {
  return opts.query?.(concept) ?? absent("gitnexus query");
}

/** Answers one `node <cli> <subcommand> ...` spawn. */
function play(args: string[], repo: string, opts: FakeGitnexusOptions): Promise<RunResult> {
  const subcommand = args[1] ?? "";
  if (subcommand === "analyze") return playAnalyze(repo, opts);
  if (subcommand === "query") return Promise.resolve(playQuery(args[2] ?? "", opts));
  return Promise.resolve(absent(`gitnexus ${subcommand}`));
}

export function fakeGitnexus(opts: FakeGitnexusOptions = {}): FakeGitnexus {
  const spawns: Spawn[] = [];
  const run: Runner = async (cmd, args, runOpts) => {
    if (cmd === "git") return defaultRunner(cmd, args, runOpts);
    spawns.push({ cmd, args, opts: runOpts });
    if (cmd !== process.execPath) return absent(cmd);
    return play(args, runOpts?.cwd ?? "", opts);
  };
  return { spawns, run };
}
