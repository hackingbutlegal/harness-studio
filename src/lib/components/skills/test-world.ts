/**
 * Test support for Skills: an in-memory studio folder and repo, a fake `Runner` that stands in
 * for git, a scripted plugin eval behind the agent boundary, and result documents in the
 * shape the real tool wrote on 2.1.312. Only the process and filesystem boundary is faked;
 * every check runs the real component.
 */
import { readFileSync } from "node:fs";

import { buildPluginEvalArgv } from "@/lib/agent/claude-runner";
import { fakeHost, unavailableHost } from "@/lib/agent/fake-runner";
import type { PluginEvalRequest, PluginEvalRunner } from "@/lib/agent/types";
import { EXAMPLE_CONFIG, type SkillsConfig } from "@/lib/components/skills/config";
import { skills } from "@/lib/components/skills";
import type { EvalCtx, GenCtx } from "@/lib/components/types";
import type { TargetConfig } from "@/lib/config/target-config";
import type { RunResult, Runner } from "@/lib/evidence/git";

export const SHA = "0123456789abcdef0123456789abcdef01234567";
export const SETTINGS = EXAMPLE_CONFIG;
export const SKILL_FILE = ".claude/skills/handoff-bundle/SKILL.md";
export const RESULT_REL = ".work/skills-eval/result.json";
/** Where the in-memory studio folder's `.work` would be on disk. */
export const WORK_DIR = "/repo_studio/.work";

export function cfgWith(settings: SkillsConfig | undefined): TargetConfig {
  return {
    id: "demo",
    repoPath: "/repo",
    studioPath: "/repo_studio",
    usage: "run-from-studio",
    label: "Demo",
    task: "review a suspected finding",
    agentInstructionFile: "CLAUDE.md",
    hooksFile: ".claude/settings.json",
    orchestration: { adapter: "no-runtime", handle: {} },
    readiness: [],
    commandAllowlist: [],
    containerEngine: "docker",
    ...(settings === undefined ? {} : { components: { skills: settings } }),
  };
}

/** Trimmed from the real `--json` output of two runs on claude 2.1.312. */
export type EvalDoc = Record<string, unknown> & {
  cases: {
    name: string;
    aggregates: { score: number };
    arms: { with: Record<string, unknown>[] };
  }[];
};

function fixture(name: string): EvalDoc {
  const url = new URL(`./__fixtures__/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, "utf8")) as EvalDoc;
}

export const passDoc = (): EvalDoc => fixture("eval-pass");
export const costAbortDoc = (): EvalDoc => fixture("eval-cost-abort");

/** The pass document with `name` rescored to 0 and its grader marked failed. */
export function withCaseFailed(name: string): EvalDoc {
  const doc = passDoc();
  const failed = doc.cases.find((c) => c.name === name);
  if (failed === undefined) throw new Error(`no case ${name} in the fixture`);
  failed.aggregates.score = 0;
  for (const run of failed.arms.with) {
    run["score"] = 0;
    run["passed"] = false;
    run["graders"] = [{ name: "g", passed: false, weight: 1, explanation: "Skill count off" }];
  }
  return doc;
}

export type ProcessCall = {
  cmd: string;
  args: string[];
  cwd: string | undefined;
  timeoutMs: number | undefined;
};

/** What the fake `claude plugin eval` does: the result text to write (or none) and how it ends. */
export type ScriptedEval = {
  exitCode: number | null;
  stderr: string;
  result: string | undefined;
  timedOut?: boolean;
};

export type World = {
  /** The studio folder: the instruction file and the generated skill. */
  files: Record<string, string>;
  /** The target repo, which no check may change. */
  target: Record<string, string>;
  written: Record<string, string>;
  /** Every command sent to the generic process runner. */
  calls: ProcessCall[];
  /** Every request sent to the agent boundary's plugin eval. */
  evals: PluginEvalRequest[];
  eval: ScriptedEval;
};

export function genCtx(files: Record<string, string>, cfg = cfgWith(SETTINGS)): GenCtx {
  return {
    cfg,
    readFile: async (p) => files[p] ?? null,
    readTarget: async () => null,
  };
}

function runnerFor(world: World): Runner {
  return async (cmd, args, opts = {}): Promise<RunResult> => {
    world.calls.push({ cmd, args, cwd: opts.cwd, timeoutMs: opts.timeoutMs });
    if (cmd === "git" && args.includes("rev-parse")) {
      return { code: 0, stdout: `${SHA}\n`, stderr: "" };
    }
    return { code: 127, stdout: "", stderr: `unexpected command ${cmd}` };
  };
}

function pluginEvalFor(world: World): PluginEvalRunner {
  return async (req) => {
    world.evals.push(req);
    const { result, exitCode, stderr, timedOut } = world.eval;
    if (result !== undefined) world.written["skills-eval/result.json"] = result;
    return { argv: buildPluginEvalArgv(req), exitCode, stderr, timedOut: timedOut ?? false };
  };
}

/** A studio folder with the plan applied, unless `built` is false, and an eval that passes. */
export async function makeWorld(
  overrides: Partial<World> = {},
  cfg = cfgWith(SETTINGS),
  built = true,
): Promise<World> {
  const files: Record<string, string> = { "CLAUDE.md": "# Demo\n" };
  if (built) {
    const plan = await skills.plan(genCtx(files, cfg));
    for (const change of plan.changes) files[change.path] = change.after;
  }
  return {
    files,
    target: { "README.md": "# Target\n", "src/index.ts": "export {};\n" },
    written: {},
    calls: [],
    evals: [],
    eval: { exitCode: 0, stderr: "", result: JSON.stringify(passDoc()) },
    ...overrides,
  };
}

export function evalCtx(world: World, cfg = cfgWith(SETTINGS), available = true): EvalCtx {
  return {
    cfg,
    adapter: {
      start: async () => ({ runId: "r1", label: "io.harness-studio.run=r1" }),
      stop: async () => undefined,
      status: async () => ({ running: false, detail: "no runtime" }),
      readiness: async () => [],
    },
    run: runnerFor(world),
    readFile: async (p) => {
      if (p.startsWith(".work/")) return world.written[p.slice(".work/".length)] ?? null;
      return world.files[p] ?? null;
    },
    readTarget: async (p) => world.target[p] ?? null,
    writeWorkFile: async (rel, content) => {
      world.written[rel] = content;
      return `${WORK_DIR}/${rel}`;
    },
    now: () => new Date("2026-10-27T12:00:00.000Z"),
    agent: available
      ? fakeHost({}, [], pluginEvalFor(world))
      : unavailableHost("claude is not installed in this test"),
  };
}

export function evalCalls(world: World): PluginEvalRequest[] {
  return world.evals;
}
