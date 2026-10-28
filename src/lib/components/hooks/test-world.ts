/**
 * Test support for Hooks: a real temporary repo with its sibling studio folder, the plan
 * applied into the studio folder, and an evaluation context over both. Only the agent and
 * process boundary is faked; the generated hook scripts run for real from the studio folder.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { AgentHost } from "@/lib/agent/policy";
import { hooks } from "@/lib/components/hooks";
import type { HooksConfig } from "@/lib/components/hooks/config";
import { newWorldDirs } from "@/lib/components/test-world-dirs";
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
    readFile: (path) => readRepoFile(cfg.studioPath, path),
    readTarget: (path) => readRepoFile(cfg.repoPath, path),
  };
}

/**
 * A fresh repo holding `CLAUDE.md` and its studio folder holding `files`, with the plan
 * applied into the studio folder unless `built` is false.
 */
export async function makeRepo(
  entry: HooksConfig | undefined,
  files: Record<string, string> = {},
  built = true,
): Promise<TargetConfig> {
  const { repo, studio } = await newWorldDirs("hs-hooks");
  const cfg = cfgFor(repo, entry);
  await writeRepoFile(repo, "CLAUDE.md", "# Demo\n");
  for (const [rel, content] of Object.entries(files)) await writeRepoFile(studio, rel, content);
  if (built && entry !== undefined) {
    const plan = await hooks.plan(genCtx(cfg));
    for (const change of plan.changes) await writeRepoFile(studio, change.path, change.after);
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
    readFile: (path) => readRepoFile(cfg.studioPath, path),
    readTarget: (path) => readRepoFile(cfg.repoPath, path),
    writeWorkFile: async (rel, content) => {
      await writeRepoFile(cfg.studioPath, join(".work", rel), content);
      return join(cfg.studioPath, ".work", rel);
    },
    agent,
    now: () => NOW,
  };
}
