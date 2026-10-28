/**
 * Test support for Telemetry: a real repo in a temp directory, the plan applied to it, and an
 * evaluation context over the real filesystem and the real process runner. Only the agent
 * boundary is faked, by the callers, with `fakeHost`.
 */
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { AgentHost } from "@/lib/agent/policy";
import { unavailableHost } from "@/lib/agent/fake-runner";
import { telemetry } from "@/lib/components/telemetry";
import { EXAMPLE_CONFIG, type TelemetryConfig } from "@/lib/components/telemetry/config";
import type { EvalCtx, GenCtx } from "@/lib/components/types";
import type { TargetConfig } from "@/lib/config/target-config";
import { defaultRunner, type Runner } from "@/lib/evidence/git";
import { writeFileAtomic } from "@/lib/fs/atomic";

export const NOW = new Date("2026-10-27T12:00:00.000Z");

export function cfgFor(repoPath: string, entry: TelemetryConfig | undefined): TargetConfig {
  return {
    id: "demo",
    repoPath,
    studioPath: `${repoPath}_studio`,
    usage: "run-from-studio",
    label: "Demo",
    task: "research the demo",
    agentInstructionFile: "CLAUDE.md",
    hooksFile: ".claude/settings.json",
    orchestration: { adapter: "no-runtime", handle: {} },
    readiness: [],
    commandAllowlist: [],
    containerEngine: "docker",
    ...(entry === undefined ? {} : { components: { telemetry: entry } }),
  };
}

export async function newRepo(files: Record<string, string> = {}): Promise<string> {
  const repo = await mkdtemp(join(tmpdir(), "telemetry-"));
  await put(repo, { "CLAUDE.md": "# Demo\n", ...files });
  return repo;
}

export async function put(repo: string, files: Record<string, string>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(repo, path)), { recursive: true });
    await writeFile(join(repo, path), content, "utf8");
  }
}

export async function slurp(repo: string, path: string): Promise<string | null> {
  try {
    return await readFile(join(repo, path), "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
}

export function genCtx(repo: string, cfg: TargetConfig): GenCtx {
  return { cfg, readFile: (path) => slurp(repo, path), readTarget: (path) => slurp(repo, path) };
}

/** Applies the component's plan to the repo, as the studio's apply step does. */
export async function build(repo: string, cfg: TargetConfig): Promise<void> {
  const plan = await telemetry.plan(genCtx(repo, cfg));
  for (const change of plan.changes) await put(repo, { [change.path]: change.after });
}

export function evalCtx(
  repo: string,
  cfg: TargetConfig,
  agent: AgentHost = unavailableHost(),
): EvalCtx {
  return {
    cfg,
    adapter: {
      start: async () => ({ runId: "r1", label: "io.harness-studio.run=r1" }),
      stop: async () => undefined,
      status: async () => ({ running: false, detail: "no runtime" }),
      readiness: async () => [],
    },
    run: defaultRunner,
    readFile: (path) => slurp(repo, path),
    readTarget: (path) => slurp(repo, path),
    writeWorkFile: async (rel, content) => {
      const path = join(repo, ".work", rel);
      await writeFileAtomic(path, content);
      return path;
    },
    now: () => NOW,
    agent,
  };
}

export function withRunner(ctx: EvalCtx, run: Runner): EvalCtx {
  return { ...ctx, run };
}

export const SETTINGS: TelemetryConfig = EXAMPLE_CONFIG;

export type ScriptRun = { code: number; stdout: string; stderr: string };

/** Runs a generated script with real bash, a stdin payload and optional env overrides. */
export function runScript(
  repo: string,
  args: string[],
  stdin: string,
  env: Record<string, string> = {},
): Promise<ScriptRun> {
  return new Promise((resolve) => {
    const child = execFile(
      "/bin/bash",
      args,
      { cwd: repo, env: { ...process.env, ...env }, encoding: "utf8" },
      (error, stdout, stderr) => {
        const code = error === null ? 0 : typeof error.code === "number" ? error.code : 1;
        resolve({ code, stdout, stderr });
      },
    );
    child.stdin?.end(stdin);
  });
}
