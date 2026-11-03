/**
 * Test support for Deterministic Tools: an in-memory repo and studio folder, a fake `Runner`
 * that answers git and semgrep calls, and builders for Semgrep's JSON output. Only the
 * process and filesystem boundary is faked; every check runs through the real component.
 */
import { unavailableHost } from "@/lib/agent/fake-runner";
import { deterministicTools } from "@/lib/components/deterministic-tools";
import {
  EXAMPLE_CONFIG,
  type DeterministicToolsConfig,
} from "@/lib/components/deterministic-tools/config";
import { artifactPaths } from "@/lib/components/deterministic-tools/generate";
import type { EvalCtx, GenCtx } from "@/lib/components/types";
import type { TargetConfig } from "@/lib/config/target-config";
import type { RunResult, Runner } from "@/lib/evidence/git";

export const SHA = "0123456789abcdef0123456789abcdef01234567";
export const SETTINGS = EXAMPLE_CONFIG;
export const PATHS = artifactPaths(SETTINGS);
export const REPO = "/repo";
export const STUDIO = "/repo_studio";

export function cfgWith(settings: DeterministicToolsConfig | undefined): TargetConfig {
  return {
    id: "demo",
    repoPath: REPO,
    studioPath: STUDIO,
    usage: "run-from-studio",
    label: "Demo",
    task: "inventory process and raw SQL calls",
    agentInstructionFile: "CLAUDE.md",
    hooksFile: ".claude/settings.json",
    orchestration: { adapter: "no-runtime", handle: {} },
    readiness: [],
    commandAllowlist: [],
    containerEngine: "docker",
    ...(settings === undefined ? {} : { components: { "deterministic-tools": settings } }),
  };
}

export const SOURCES: Record<string, string> = {
  "src/Jobs/Runner.cs": [
    "using System.Diagnostics;",
    "class Runner {",
    '  void A() { Process.Start("ls"); }',
    '  void B() { Process.Start("ls"); }',
    "}",
    "",
  ].join("\n"),
  "src/Data/Users.cs": [
    "class Users {",
    "  // héllo: a multi-byte character before the match",
    "  void Q(Ctx ctx, string sql) { ctx.Users.FromSqlRaw(sql); }",
    "}",
    "",
  ].join("\n"),
  "src/Api/Clean.cs": "class Clean { }\n",
  "README.md": "# demo\n",
};

export type Hit = Record<string, unknown>;

/** A Semgrep result for the `nth` occurrence of `expression`, as logged-out Semgrep emits it. */
export function hit(path: string, content: string, expression: string, nth = 0): Hit {
  let index = -1;
  for (let i = 0; i <= nth; i += 1) index = content.indexOf(expression, index + 1);
  if (index === -1) throw new Error(`no occurrence ${nth} of ${expression} in ${path}`);
  const before = content.slice(0, index);
  const line = before.split("\n").length;
  const col = index - before.lastIndexOf("\n");
  const offset = Buffer.byteLength(before);
  return {
    check_id: SETTINGS.rule.id,
    path,
    start: { line, col, offset },
    end: { line, col: col + expression.length, offset: offset + Buffer.byteLength(expression) },
    extra: {
      message: SETTINGS.rule.message,
      metadata: {},
      severity: "INFO",
      fingerprint: "requires login",
      lines: "requires login",
      engine_kind: "OSS",
    },
  };
}

/** A complete `semgrep scan --json` stdout. */
export function semgrepOut(results: Hit[], scanned: string[], errors: unknown[] = []): RunResult {
  const doc = { version: "1.140.0", results, errors, paths: { scanned }, skipped_rules: [] };
  return { code: 0, stdout: JSON.stringify(doc), stderr: "" };
}

export type World = {
  /** The target repo's files: the sources the scan covers. */
  files: Record<string, string>;
  /** The studio folder's files: the instruction file, the rule, its cases and the script. */
  studio: Record<string, string>;
  tracked: string[];
  untracked: string[];
  head: string;
  semgrepInstalled: boolean;
  regression: (world: World) => RunResult;
  /** Answers a scan over the repo; `args` is Semgrep's argv, whose tail names the targets. */
  scan: (world: World, args: string[]) => RunResult;
  written: Record<string, string>;
  calls: { cmd: string; args: string[]; cwd: string | undefined; timeoutMs: number | undefined }[];
};

export function passingRegression(world: World): RunResult {
  const content = world.studio[PATHS.shouldMatch] ?? "";
  return semgrepOut(
    [hit(PATHS.shouldMatch, content, 'Process.Start("ls")')],
    [PATHS.shouldMatch, PATHS.shouldNotMatch],
  );
}

/** The scan a correct rule produces over SOURCES: three matches, every present .cs file scanned. */
export function fullScan(world: World): RunResult {
  const runner = world.files["src/Jobs/Runner.cs"] ?? "";
  const users = world.files["src/Data/Users.cs"] ?? "";
  const scanned = world.tracked.filter(
    (p) => p.startsWith("src/") && p.endsWith(".cs") && world.files[p] !== undefined,
  );
  return semgrepOut(
    [
      hit("src/Jobs/Runner.cs", runner, 'Process.Start("ls")', 1),
      hit("src/Data/Users.cs", users, "ctx.Users.FromSqlRaw(sql)"),
      hit("src/Jobs/Runner.cs", runner, 'Process.Start("ls")', 0),
    ],
    scanned,
  );
}

function under(path: string, roots: string[]): boolean {
  return roots.some((root) => root === "." || path === root || path.startsWith(`${root}/`));
}

function gitResponse(world: World, args: string[]): RunResult {
  const ok = (stdout: string): RunResult => ({ code: 0, stdout, stderr: "" });
  if (args.includes("rev-parse")) return ok(`${world.head}\n`);
  if (args.includes("ls-files")) {
    const roots = args.slice(args.indexOf("--") + 1);
    const listed = args.includes("--others") ? world.untracked : world.tracked;
    const files = listed.filter((path) => under(path, roots));
    return ok(files.map((path) => `${path}\0`).join(""));
  }
  return { code: 1, stdout: "", stderr: `unexpected git ${args.join(" ")}` };
}

function runnerFor(world: World): Runner {
  return async (cmd, args, opts = {}) => {
    world.calls.push({ cmd, args, cwd: opts.cwd, timeoutMs: opts.timeoutMs });
    if (cmd === "git") return gitResponse(world, args);
    if (cmd === "semgrep") {
      return world.semgrepInstalled
        ? { code: 0, stdout: "1.140.0\n", stderr: "" }
        : { code: 1, stdout: "", stderr: "spawn semgrep ENOENT" };
    }
    if (cmd === "env" && args.includes("semgrep")) {
      return args.includes(PATHS.shouldMatch) ? world.regression(world) : world.scan(world, args);
    }
    return { code: 127, stdout: "", stderr: `unexpected command ${cmd}` };
  };
}

export function genCtx(files: Record<string, string>, cfg = cfgWith(SETTINGS)): GenCtx {
  return {
    cfg,
    readFile: async (p) => files[p] ?? null,
    readTarget: async () => null,
  };
}

/** A repo with SOURCES tracked and a studio folder with the plan applied when configured. */
export async function makeWorld(
  overrides: Partial<World> = {},
  cfg = cfgWith(SETTINGS),
): Promise<World> {
  const studio: Record<string, string> = { "CLAUDE.md": "# Demo\n" };
  if (cfg.components?.["deterministic-tools"] !== undefined) {
    const plan = await deterministicTools.plan(genCtx(studio, cfg));
    for (const change of plan.changes) studio[change.path] = change.after;
  }
  return {
    files: { ...SOURCES },
    studio,
    tracked: Object.keys(SOURCES),
    untracked: [],
    head: SHA,
    semgrepInstalled: true,
    regression: passingRegression,
    scan: fullScan,
    written: {},
    calls: [],
    ...overrides,
  };
}

export function evalCtx(world: World, cfg = cfgWith(SETTINGS)): EvalCtx {
  return {
    cfg,
    adapter: {
      start: async () => ({ runId: "r1", label: "io.harness-studio.run=r1" }),
      stop: async () => undefined,
      status: async () => ({ running: false, detail: "no runtime" }),
      readiness: async () => [],
    },
    run: runnerFor(world),
    readFile: async (p) => world.studio[p] ?? null,
    readTarget: async (p) => world.files[p] ?? null,
    writeWorkFile: async (rel, content) => {
      world.written[rel] = content;
      return `${STUDIO}/.work/${rel}`;
    },
    now: () => new Date("2026-10-27T12:00:00.000Z"),
    agent: unavailableHost(),
  };
}

/** The saved `.work/scans/<id>.json`, parsed. */
export function scanRecord(world: World): Record<string, unknown> {
  const text = world.written[PATHS.recordWork];
  if (text === undefined) throw new Error("no scan record was written");
  return JSON.parse(text) as Record<string, unknown>;
}

export function scanCalls(world: World): string[][] {
  return world.calls.filter((c) => c.cmd === "env").map((c) => c.args);
}
