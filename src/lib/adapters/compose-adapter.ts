import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { z } from "zod";

import { runProbes } from "@/lib/adapters/probes";
import {
  RUN_LABEL,
  runLabel,
  type Adapter,
  type StartResult,
  type StatusResult,
} from "@/lib/adapters/types";
import type { TargetConfig } from "@/lib/config/target-config";
import type { RunResult, Runner } from "@/lib/evidence/git";

export interface ComposeAdapterDeps {
  writeFile: (path: string, content: string) => Promise<void>;
}

const psEntrySchema = z.object({ Service: z.string(), State: z.string() });
const psOutputSchema = z.array(psEntrySchema);

function requireHandle(cfg: TargetConfig, key: string): string {
  const value = cfg.orchestration.handle[key];
  if (value === undefined || value === "") {
    throw new Error(
      `compose adapter: orchestration.handle is missing "${key}" for target "${cfg.id}"`,
    );
  }
  return value;
}

function composeBase(cfg: TargetConfig): string[] {
  return ["compose", "-p", requireHandle(cfg, "project"), "-f", requireHandle(cfg, "file")];
}

function check(step: string, result: RunResult): RunResult {
  if (result.code !== 0) {
    throw new Error(`compose adapter: ${step} failed (code ${result.code}): ${result.stderr}`);
  }
  return result;
}

function overrideYaml(services: string[], runId: string): string {
  const lines = ["services:"];
  for (const service of services) {
    lines.push(`  ${JSON.stringify(service)}:`);
    lines.push("    labels:");
    lines.push(`      ${JSON.stringify(RUN_LABEL)}: ${JSON.stringify(runId)}`);
  }
  return `${lines.join("\n")}\n`;
}

async function start(
  deps: ComposeAdapterDeps,
  cfg: TargetConfig,
  runId: string,
  run: Runner,
): Promise<StartResult> {
  const label = runLabel(runId);
  const base = composeBase(cfg);
  const engine = cfg.containerEngine;
  const opts = { cwd: cfg.repoPath };
  const listed = check(
    "config --services",
    await run(engine, [...base, "config", "--services"], opts),
  );
  const named = listed.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  if (named.length === 0) {
    throw new Error(`compose adapter: config --services listed no services for "${cfg.id}"`);
  }
  const overridePath = join(cfg.repoPath, ".work", `compose-override.${runId}.yml`);
  await deps.writeFile(overridePath, overrideYaml(named, runId));
  check("up -d", await run(engine, [...base, "-f", overridePath, "up", "-d"], opts));
  return { runId, label };
}

async function stop(cfg: TargetConfig, runId: string, run: Runner): Promise<void> {
  const filter = `label=${runLabel(runId)}`;
  const engine = cfg.containerEngine;
  const opts = { cwd: cfg.repoPath };
  const listed = check("ps (run label)", await run(engine, ["ps", "-q", "--filter", filter], opts));
  const ids = listed.stdout.split(/\s+/).filter((id) => id !== "");
  if (ids.length === 0) {
    return;
  }
  check("stop", await run(engine, ["stop", ...ids], opts));
}

function parsePsOutput(stdout: string): z.infer<typeof psOutputSchema> {
  const trimmed = stdout.trim();
  if (trimmed.startsWith("[")) {
    return psOutputSchema.parse(JSON.parse(trimmed));
  }
  const lines = trimmed.split("\n").filter((line) => line.trim() !== "");
  return psOutputSchema.parse(lines.map((line) => JSON.parse(line)));
}

async function status(cfg: TargetConfig, run: Runner): Promise<StatusResult> {
  const base = composeBase(cfg);
  const result = await run(cfg.containerEngine, [...base, "ps", "--format", "json"], {
    cwd: cfg.repoPath,
  });
  if (result.code !== 0) {
    return { running: false, detail: `compose ps failed (code ${result.code}): ${result.stderr}` };
  }
  let entries: z.infer<typeof psOutputSchema>;
  try {
    entries = parsePsOutput(result.stdout);
  } catch {
    return { running: false, detail: `unparseable ps output: ${result.stdout.slice(0, 200)}` };
  }
  if (entries.length === 0) {
    return { running: false, detail: "no containers" };
  }
  return {
    running: entries.every((entry) => entry.State === "running"),
    detail: entries.map((entry) => `${entry.Service}: ${entry.State}`).join(", "),
  };
}

/**
 * Builds a Docker/Podman Compose adapter.
 *
 * `start` labels every service with `io.harness-studio.run=<runId>` through a
 * generated override file; `stop` only stops containers carrying that label,
 * so adopted or user-started containers are never touched.
 *
 * Args:
 *   deps: The file-writing boundary used for the override file.
 *
 * Returns:
 *   An Adapter driven by `orchestration.handle.file` and `orchestration.handle.project`.
 */
export function createComposeAdapter(deps: ComposeAdapterDeps): Adapter {
  return {
    start: (cfg, runId, run) => start(deps, cfg, runId, run),
    stop,
    status,
    readiness: runProbes,
  };
}

async function writeFileCreatingParent(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content, "utf8");
}

export const composeAdapter: Adapter = createComposeAdapter({
  writeFile: writeFileCreatingParent,
});
