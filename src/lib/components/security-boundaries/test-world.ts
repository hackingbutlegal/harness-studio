/**
 * Test support for Security Boundaries: a real repo in a temp directory with the generated
 * files written to disk, so the deny hook runs for real. Only the agent is ever faked.
 */
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { securityBoundaries } from "@/lib/components/security-boundaries";
import {
  EXAMPLE_CONFIG,
  type SecurityBoundariesConfig,
} from "@/lib/components/security-boundaries/config";
import { SCRIPT_PATH } from "@/lib/components/security-boundaries/settings";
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

export type World = { dir: string; cfg: TargetConfig; cleanup: () => Promise<void> };

export async function writeRepoFile(dir: string, rel: string, content: string): Promise<void> {
  await mkdir(dirname(join(dir, rel)), { recursive: true });
  await writeFile(join(dir, rel), content);
}

export function genCtx(dir: string, cfg: TargetConfig): GenCtx {
  const read = async (rel: string) => {
    try {
      return await readFile(join(dir, rel), "utf8");
    } catch {
      return null;
    }
  };
  return { cfg, readFile: read, readTarget: read };
}

/** Plans and applies the component into a fresh temp repo, as Generate then Apply would. */
export async function builtWorld(
  settings: SecurityBoundariesConfig | null = SETTINGS,
): Promise<World> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "roe-")));
  const cfg = cfgFor(dir, settings);
  await writeRepoFile(dir, "CLAUDE.md", "# Demo\n");
  if (settings !== null) {
    const plan = await securityBoundaries.plan(genCtx(dir, cfg));
    for (const change of plan.changes) await writeRepoFile(dir, change.path, change.after);
  }
  return { dir, cfg, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

/** An evaluation context over a real directory, real processes and the given agent host. */
export function evalCtx(
  world: World,
  overrides: Partial<EvalCtx> & Pick<EvalCtx, "agent">,
): EvalCtx {
  const { dir, cfg } = world;
  return {
    cfg,
    adapter: undefined as never,
    run: defaultRunner,
    readFile: genCtx(dir, cfg).readFile,
    readTarget: genCtx(dir, cfg).readFile,
    writeWorkFile: async (rel, content) => {
      await writeRepoFile(dir, join(".work", rel), content);
      return join(dir, ".work", rel);
    },
    now: () => NOW,
    ...overrides,
  };
}

export type HookRun = { code: number; stderr: string };

/** Runs the generated script with a payload on stdin, as Claude Code would. */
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
