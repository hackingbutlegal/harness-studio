/**
 * Test support for Hooks: a real temporary repo directory, the plan applied to it, and an
 * evaluation context over it. Only the agent and process boundary is faked; the generated
 * hook scripts run for real.
 */
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { AgentHost } from "@/lib/agent/policy";
import { hooks } from "@/lib/components/hooks";
import type { HooksConfig } from "@/lib/components/hooks/config";
import type { EvalCtx, GenCtx } from "@/lib/components/types";
import type { TargetConfig } from "@/lib/config/target-config";

export const NOW = new Date("2026-10-27T12:00:00.000Z");

export function cfgFor(repoPath: string, entry: HooksConfig | undefined): TargetConfig {
  return {
    id: "demo",
    repoPath,
    studioPath: `${repoPath}_studio`,
    usage: "run-from-studio",
    label: "Demo",
    task: "demo task",
    agentInstructionFile: "CLAUDE.md",
    hooksFile: ".claude/settings.json",
    orchestration: { adapter: "no-runtime", handle: {} },
    readiness: [],
    commandAllowlist: [],
    containerEngine: "docker",
    ...(entry === undefined ? {} : { components: { hooks: entry } }),
  };
}

export async function writeRepoFile(repo: string, rel: string, content: string): Promise<void> {
  await mkdir(dirname(join(repo, rel)), { recursive: true });
  await writeFile(join(repo, rel), content);
}

export async function readRepoFile(repo: string, rel: string): Promise<string | null> {
  try {
    return await readFile(join(repo, rel), "utf8");
  } catch {
    return null;
  }
}

export function genCtx(cfg: TargetConfig): GenCtx {
  return {
    cfg,
    readFile: (path) => readRepoFile(cfg.repoPath, path),
    readTarget: (path) => readRepoFile(cfg.repoPath, path),
  };
}

/** A fresh repo directory holding `files`, with the plan applied unless `built` is false. */
export async function makeRepo(
  entry: HooksConfig | undefined,
  files: Record<string, string> = {},
  built = true,
): Promise<TargetConfig> {
  const repo = await mkdtemp(join(tmpdir(), "hs-hooks-"));
  const cfg = cfgFor(repo, entry);
  await writeRepoFile(repo, "CLAUDE.md", "# Demo\n");
  for (const [rel, content] of Object.entries(files)) await writeRepoFile(repo, rel, content);
  if (built && entry !== undefined) {
    const plan = await hooks.plan(genCtx(cfg));
    for (const change of plan.changes) await writeRepoFile(repo, change.path, change.after);
  }
  return cfg;
}

export function evalCtx(cfg: TargetConfig, agent: AgentHost): EvalCtx {
  return {
    cfg,
    adapter: {
      start: async () => ({ runId: "r1", label: "io.harness-studio.run=r1" }),
      stop: async () => undefined,
      status: async () => ({ running: false, detail: "no runtime" }),
      readiness: async () => [],
    },
    run: async () => ({ code: 1, stdout: "", stderr: "not a git repo" }),
    readFile: (path) => readRepoFile(cfg.repoPath, path),
    readTarget: (path) => readRepoFile(cfg.repoPath, path),
    writeWorkFile: async (rel, content) => {
      await writeRepoFile(cfg.repoPath, join(".work", rel), content);
      return join(cfg.repoPath, ".work", rel);
    },
    agent,
    now: () => NOW,
  };
}
