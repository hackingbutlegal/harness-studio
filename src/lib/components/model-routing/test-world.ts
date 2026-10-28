/**
 * Test support for Model Routing: a target config, a generation context over an in-memory
 * repo, and an evaluation context over a real temp directory so the fake agent's ledger
 * lines land on disk where the check reads them.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { modelRouting } from "@/lib/components/model-routing";
import { EXAMPLE_CONFIG, type ModelRoutingConfig } from "@/lib/components/model-routing/config";
import type { EvalCtx, GenCtx } from "@/lib/components/types";
import type { AgentHost } from "@/lib/agent/policy";
import type { TargetConfig } from "@/lib/config/target-config";
import type { Runner } from "@/lib/evidence/git";

export const SHA = "0123456789abcdef0123456789abcdef01234567";
export const NOW = new Date("2026-10-27T12:00:00.000Z");

export function cfgWith(entry: ModelRoutingConfig | undefined, repoPath = "/repo"): TargetConfig {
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
    ...(entry === undefined ? {} : { components: { "model-routing": entry } }),
  };
}

export function genCtx(files: Record<string, string>, cfg = cfgWith(EXAMPLE_CONFIG)): GenCtx {
  return {
    cfg,
    readFile: async (p) => files[p] ?? null,
    readTarget: async (p) => files[p] ?? null,
  };
}

/** The repo files after the plan is applied to a repo holding only `# Demo`. */
export async function built(cfg = cfgWith(EXAMPLE_CONFIG)): Promise<Record<string, string>> {
  const files: Record<string, string> = { "CLAUDE.md": "# Demo\n" };
  for (const change of (await modelRouting.plan(genCtx(files, cfg))).changes) {
    files[change.path] = change.after;
  }
  return files;
}

const gitRunner: Runner = async () => ({ code: 0, stdout: `${SHA}\n`, stderr: "" });

async function readOrNull(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
}

/** Writes `files` under `dir` and returns an evaluation context rooted there. */
export async function evalCtx(
  dir: string,
  files: Record<string, string>,
  agent: AgentHost,
  entry: ModelRoutingConfig | null = EXAMPLE_CONFIG,
): Promise<EvalCtx> {
  for (const [rel, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, rel)), { recursive: true });
    await writeFile(join(dir, rel), content);
  }
  return {
    cfg: cfgWith(entry ?? undefined, dir),
    adapter: {
      start: async () => ({ runId: "r1", label: "io.harness-studio.run=r1" }),
      stop: async () => undefined,
      status: async () => ({ running: false, detail: "no runtime" }),
      readiness: async () => [],
    },
    run: gitRunner,
    readFile: (p) => readOrNull(join(dir, p)),
    readTarget: (p) => readOrNull(join(dir, p)),
    writeWorkFile: async (rel, content) => {
      const path = join(dir, ".work", rel);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, content);
      return path;
    },
    agent,
    now: () => NOW,
  };
}
