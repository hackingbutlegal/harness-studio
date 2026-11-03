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
import { ensureRepoDir, workRelPath, writeRepoFile } from "@/lib/api/repo-fs";
import type { TargetConfig } from "@/lib/config/target-config";
import type { RunResult, Runner } from "@/lib/evidence/git";

export interface ComposeAdapterDeps {
  /**
   * Writes `<studio>/.work/<rel>` and returns its absolute path. The studio folder is the
   * only place the adapter writes; the repo is never touched.
   */
  writeWorkFile: (studioPath: string, rel: string, content: string) => Promise<string>;
}

const QUERY_TIMEOUT_MS = 60_000;
const UP_TIMEOUT_MS = 600_000;
const STOP_TIMEOUT_MS = 120_000;
const RM_TIMEOUT_MS = 60_000;

const psEntrySchema = z.object({
  Service: z.string(),
  State: z.string(),
  /** Absent, empty or null when the service has no healthcheck. */
  Health: z.string().nullish(),
});
const psOutputSchema = z.array(psEntrySchema);
type PsEntry = z.infer<typeof psEntrySchema>;

function requireHandle(cfg: TargetConfig, key: string): string {
  const value = cfg.orchestration.handle[key];
  if (value === undefined || value === "") {
    throw new Error(
      `compose adapter: orchestration.handle is missing "${key}" for target "${cfg.id}"`,
    );
  }
  return value;
}

/**
 * Reads the compose handle from a target config.
 *
 * Returns:
 *   The compose project name and file.
 *
 * Throws:
 *   Error naming the target and the missing key when `project` or `file` is absent or empty.
 */
export function composeHandle(cfg: TargetConfig): { project: string; file: string } {
  return { project: requireHandle(cfg, "project"), file: requireHandle(cfg, "file") };
}

function composeBase(cfg: TargetConfig): string[] {
  const { project, file } = composeHandle(cfg);
  return ["compose", "-p", project, "-f", file];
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

function splitIds(stdout: string): string[] {
  return stdout.split(/\s+/).filter((id) => id !== "");
}

async function refuseExistingProject(
  cfg: TargetConfig,
  base: string[],
  run: Runner,
): Promise<void> {
  const listed = check(
    "ps -q --all (existing project)",
    await run(cfg.containerEngine, [...base, "ps", "-q", "--all"], {
      cwd: cfg.repoPath,
      timeoutMs: QUERY_TIMEOUT_MS,
    }),
  );
  if (splitIds(listed.stdout).length > 0) {
    const project = requireHandle(cfg, "project");
    throw new Error(
      `project "${project}" already has containers; adopt it (status/readiness only) ` +
        "instead of starting",
    );
  }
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
  const cwd = cfg.repoPath;
  const listed = check(
    "config --services",
    await run(engine, [...base, "config", "--services"], { cwd, timeoutMs: QUERY_TIMEOUT_MS }),
  );
  const named = listed.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  if (named.length === 0) {
    throw new Error(`compose adapter: config --services listed no services for "${cfg.id}"`);
  }
  await refuseExistingProject(cfg, base, run);
  const overridePath = await deps.writeWorkFile(
    cfg.studioPath,
    `compose-override.${runId}.yml`,
    overrideYaml(named, runId),
  );
  const upArgs = [...base, "-f", overridePath, "up", "-d"];
  check("up -d", await run(engine, upArgs, { cwd, timeoutMs: UP_TIMEOUT_MS }));
  return { runId, label };
}

/**
 * Stops and removes only the containers carrying this run's label.
 *
 * Lists `ps -q --all --filter label=io.harness-studio.run=<runId>`, then runs
 * `stop` and `rm` on exactly those ids. No other command is issued, so adopted
 * or user-started containers are never touched. Networks and volumes created by
 * `up` are left in place.
 */
async function stop(cfg: TargetConfig, runId: string, run: Runner): Promise<void> {
  const filter = `label=${runLabel(runId)}`;
  const engine = cfg.containerEngine;
  const cwd = cfg.repoPath;
  const listed = check(
    "ps (run label)",
    await run(engine, ["ps", "-q", "--all", "--filter", filter], {
      cwd,
      timeoutMs: QUERY_TIMEOUT_MS,
    }),
  );
  const ids = splitIds(listed.stdout);
  if (ids.length === 0) {
    return;
  }
  check("stop", await run(engine, ["stop", ...ids], { cwd, timeoutMs: STOP_TIMEOUT_MS }));
  check("rm", await run(engine, ["rm", ...ids], { cwd, timeoutMs: RM_TIMEOUT_MS }));
}

function parsePsOutput(stdout: string): PsEntry[] {
  const trimmed = stdout.trim();
  if (trimmed.startsWith("[")) {
    return psOutputSchema.parse(JSON.parse(trimmed));
  }
  const lines = trimmed.split("\n").filter((line) => line.trim() !== "");
  return psOutputSchema.parse(lines.map((line) => JSON.parse(line)));
}

function isHealthyRunning(entry: PsEntry): boolean {
  return entry.State === "running" && entry.Health !== "unhealthy";
}

function describeEntry(entry: PsEntry): string {
  const health = (entry.Health ?? "") === "" ? "" : ` (${entry.Health})`;
  return `${entry.Service}: ${entry.State}${health}`;
}

/**
 * Reports the compose project's state, including stopped containers (`ps --all`).
 *
 * `running` is true only when at least one container exists and every one has
 * `State === "running"` and is not `Health === "unhealthy"`.
 */
async function status(cfg: TargetConfig, run: Runner): Promise<StatusResult> {
  const base = composeBase(cfg);
  const result = await run(cfg.containerEngine, [...base, "ps", "--all", "--format", "json"], {
    cwd: cfg.repoPath,
    timeoutMs: QUERY_TIMEOUT_MS,
  });
  if (result.code !== 0) {
    return { running: false, detail: `compose ps failed (code ${result.code}): ${result.stderr}` };
  }
  let entries: PsEntry[];
  try {
    entries = parsePsOutput(result.stdout);
  } catch {
    return { running: false, detail: `unparseable ps output: ${result.stdout.slice(0, 200)}` };
  }
  if (entries.length === 0) {
    return { running: false, detail: "no containers" };
  }
  return {
    running: entries.every(isHealthyRunning),
    detail: entries.map(describeEntry).join(", "),
  };
}

/**
 * Builds a Docker/Podman Compose adapter.
 *
 * `start` labels every service with `io.harness-studio.run=<runId>` through an
 * override file generated under `<studio>/.work/`, and refuses to start a project
 * that already has containers (those must be adopted, not relabelled). `stop` only
 * stops and removes containers carrying the run label, so adopted or user-started
 * containers are never touched. `status` treats an `unhealthy` container as not running.
 *
 * Args:
 *   deps: The studio-folder write boundary used for the override file.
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

/** Confined `<studio>/.work/` write: every path part is lstat-checked and no symlink is followed. */
async function writeStudioWorkFile(
  studioPath: string,
  rel: string,
  content: string,
): Promise<string> {
  const path = workRelPath(rel);
  await ensureRepoDir(studioPath, dirname(path));
  await writeRepoFile(studioPath, path, content);
  return join(studioPath, path);
}

export const composeAdapter: Adapter = createComposeAdapter({
  writeWorkFile: writeStudioWorkFile,
});
