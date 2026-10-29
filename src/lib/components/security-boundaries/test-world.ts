/**
 * Test support for Security Boundaries: a real repo with its sibling studio folder in a temp
 * directory, the generated files written into the studio folder, so the deny hook runs for
 * real from where a Claude Code session would load it. Only the agent is ever faked.
 */
import { execFile } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { securityBoundaries } from "@/lib/components/security-boundaries";
import {
  EXAMPLE_CONFIG,
  type SecurityBoundariesConfig,
} from "@/lib/components/security-boundaries/config";
import { SCRIPT_PATH } from "@/lib/components/security-boundaries/settings";
import { newWorldDirs } from "@/lib/components/test-world-dirs";
import type { EvalCtx, GenCtx } from "@/lib/components/types";
import type { TargetConfig } from "@/lib/config/target-config";
import { defaultRunner } from "@/lib/evidence/git";

export const NOW = new Date("2026-10-27T12:00:00.000Z");

export const SETTINGS: SecurityBoundariesConfig = {
  ...EXAMPLE_CONFIG,
  scope: {
    ...EXAMPLE_CONFIG.scope,
    inScopeHosts: ["127.0.0.1", "localhost", "api.github.com", "*.example.com", "svc.test:8443"],
  },
};

export function cfgFor(
  repoPath: string,
  settings: SecurityBoundariesConfig | null = SETTINGS,
): TargetConfig {
  return {
    id: "demo",
    repoPath,
    studioPath: `${repoPath}_studio`,
    usage: "run-from-studio",
    label: "Demo",
    task: "test the demo",
    agentInstructionFile: "CLAUDE.md",
    hooksFile: ".claude/settings.json",
    orchestration: { adapter: "no-runtime", handle: {} },
    readiness: [],
    commandAllowlist: [],
    containerEngine: "docker",
    ...(settings === null ? {} : { components: { "security-boundaries": settings } }),
  };
}

/** `dir` is the studio folder, where the generated files live; `repo` is the target repo. */
export type World = { dir: string; repo: string; cfg: TargetConfig; cleanup: () => Promise<void> };

export async function writeRepoFile(dir: string, rel: string, content: string): Promise<void> {
  await mkdir(dirname(join(dir, rel)), { recursive: true });
  await writeFile(join(dir, rel), content);
}

async function readOrNull(dir: string, rel: string): Promise<string | null> {
  try {
    return await readFile(join(dir, rel), "utf8");
  } catch {
    return null;
  }
}

/** A generation context reading generated files from `dir` (the studio folder). */
export function genCtx(dir: string, cfg: TargetConfig): GenCtx {
  return {
    cfg,
    readFile: (rel) => readOrNull(dir, rel),
    readTarget: (rel) => readOrNull(cfg.repoPath, rel),
  };
}

/** Plans and applies the component into a fresh studio folder, as Generate then Apply would. */
export async function builtWorld(
  settings: SecurityBoundariesConfig | null = SETTINGS,
): Promise<World> {
  const { root, repo, studio } = await newWorldDirs("roe");
  const cfg = cfgFor(repo, settings);
  await writeRepoFile(repo, "README.md", "# Demo\n");
  if (settings !== null) {
    const plan = await securityBoundaries.plan(genCtx(studio, cfg));
    for (const change of plan.changes) await writeRepoFile(studio, change.path, change.after);
  }
  return { dir: studio, repo, cfg, cleanup: () => rm(root, { recursive: true, force: true }) };
}

/** An evaluation context over the real directories, real processes and the given agent host. */
export function evalCtx(
  world: World,
  overrides: Partial<EvalCtx> & Pick<EvalCtx, "agent">,
): EvalCtx {
  const { dir, cfg } = world;
  return {
    cfg,
    adapter: undefined as never,
    run: defaultRunner,
    readFile: (rel) => readOrNull(dir, rel),
    readTarget: (rel) => readOrNull(cfg.repoPath, rel),
    writeWorkFile: async (rel, content) => {
      await writeRepoFile(dir, join(".work", rel), content);
      return join(dir, ".work", rel);
    },
    now: () => NOW,
    ...overrides,
  };
}

export type HookRun = { code: number; stderr: string };

/** Runs the generated script with a payload on stdin from `dir`, as Claude Code would. */
export function runHook(
  dir: string,
  payload: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env,
): Promise<HookRun> {
  return new Promise((resolve) => {
    const full = { session_id: "t", cwd: dir, hook_event_name: "PreToolUse", ...payload };
    const child = execFile(
      "/bin/bash",
      [SCRIPT_PATH],
      { cwd: dir, env, encoding: "utf8" },
      (error, _stdout, stderr) => {
        const code = error === null ? 0 : typeof error.code === "number" ? error.code : 1;
        resolve({ code, stderr: stderr.trim() });
      },
    );
    child.stdin?.end(JSON.stringify(full));
  });
}

/** Runs the script with raw text on stdin, for payloads that are not JSON. */
export function runHookRaw(dir: string, stdin: string): Promise<HookRun> {
  return new Promise((resolve) => {
    const child = execFile(
      "/bin/bash",
      [SCRIPT_PATH],
      { cwd: dir, encoding: "utf8" },
      (error, _o, e) => {
        resolve({ code: typeof error?.code === "number" ? error.code : 0, stderr: e.trim() });
      },
    );
    child.stdin?.end(stdin);
  });
}

export function bashPayload(command: string): Record<string, unknown> {
  return { tool_name: "Bash", tool_input: { command } };
}

export function writePayload(filePath: string, tool = "Write"): Record<string, unknown> {
  return { tool_name: tool, tool_input: { file_path: filePath, content: "x" } };
}
