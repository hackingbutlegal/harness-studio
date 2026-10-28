/**
 * Test double for the gitnexus CLI at the process boundary: a `Runner` that answers `git` for
 * real and plays `analyze` and `query` without the package.
 *
 * `analyze` behaves like the tool where it matters to the app: it writes `.gitnexus/meta.json`
 * into its `cwd` (the app's clone) naming that checkout's HEAD, and fails like the real tool
 * when `cwd` is not a git checkout. The clone is made by real `git`, so a test sees the
 * repo's HEAD in the record only when the clone was checked out at it.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { TargetConfig } from "@/lib/config/target-config";
import { defaultRunner, type RunOptions, type RunResult, type Runner } from "@/lib/evidence/git";
import { cloneDir } from "@/lib/settings-proposal/code-graph/clone";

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

type Stats = { nodes: number; processes: number };

const DEFAULT_STATS: Stats = { nodes: 10, processes: 2 };

async function headOf(dir: string): Promise<string> {
  const result = await defaultRunner("git", ["-C", dir, "rev-parse", "HEAD"]);
  return result.code === 0 ? result.stdout.trim() : "";
}

async function writeMeta(dir: string, lastCommit: string, stats: Stats): Promise<void> {
  await mkdir(join(dir, ".gitnexus"), { recursive: true });
  const meta = {
    repoPath: dir,
    lastCommit,
    indexedAt: "2026-10-28T12:00:00.000Z",
    stats: { files: 3, nodes: stats.nodes, edges: 14, communities: 1, processes: stats.processes },
  };
  await writeFile(join(dir, ".gitnexus", "meta.json"), JSON.stringify(meta, null, 2), "utf8");
}

/**
 * Writes `.gitnexus/meta.json` into the target's clone directory the way gitnexus does,
 * naming `lastCommit` (the repo's HEAD by default). The clone itself need not exist.
 */
export async function writeFakeIndex(
  cfg: Pick<TargetConfig, "repoPath" | "studioPath">,
  stats: Stats = DEFAULT_STATS,
  lastCommit?: string,
): Promise<void> {
  await writeMeta(cloneDir(cfg), lastCommit ?? (await headOf(cfg.repoPath)), stats);
}

function absent(cmd: string): RunResult {
  return { code: 127, stdout: "", stderr: `${cmd}: not available in this test` };
}

async function playAnalyze(cwd: string, opts: FakeGitnexusOptions): Promise<RunResult> {
  await opts.gate;
  const head = await headOf(cwd);
  if (head === "") {
    return { code: 1, stdout: `  GitNexus Analyzer\n  Not a git repository: ${cwd}\n`, stderr: "" };
  }
  if (opts.writeMeta !== false) await writeMeta(cwd, head, opts.stats ?? DEFAULT_STATS);
  return opts.analyze ?? { code: 0, stdout: "Repository indexed successfully\n", stderr: "" };
}

function playQuery(concept: string, opts: FakeGitnexusOptions): RunResult {
  return opts.query?.(concept) ?? absent("gitnexus query");
}

/** Answers one `node <cli> <subcommand> ...` spawn. */
function play(args: string[], cwd: string, opts: FakeGitnexusOptions): Promise<RunResult> {
  const subcommand = args[1] ?? "";
  if (subcommand === "analyze") return playAnalyze(cwd, opts);
  if (subcommand === "query") return Promise.resolve(playQuery(args[2] ?? "", opts));
  return Promise.resolve(absent(`gitnexus ${subcommand}`));
}

/**
 * Builds the double.
 *
 * Returns:
 *   `run` to inject as `HandlerDeps.run`, and `spawns`, which records every non-git call
 *   so a test can assert what was (not) spawned.
 */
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
