import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { z } from "zod";

import {
  parseTargetConfig,
  TARGET_ID_PATTERN,
  type TargetConfig,
} from "@/lib/config/target-config";

export interface AppStorePaths {
  configPath: string;
  allowlistPath: string;
  /** Record of the lab run this app started for the target. */
  labRunPath: string;
}

/**
 * Locates the app-owned files for a target.
 *
 * Args:
 *   targetId: Target identifier.
 *   root: Directory that contains `.harness-studio`; defaults to the home directory.
 *
 * Throws:
 *   Error naming the id if it is not a slug, which keeps paths inside the store.
 */
export function appStorePaths(targetId: string, root: string = homedir()): AppStorePaths {
  if (!TARGET_ID_PATTERN.test(targetId)) {
    throw new Error(
      `Invalid target id ${JSON.stringify(targetId)}: expected letters, digits, _ or -`,
    );
  }
  const dir = join(root, ".harness-studio", "targets");
  return {
    configPath: join(dir, `${targetId}.json`),
    allowlistPath: join(dir, `${targetId}.allowlist.json`),
    labRunPath: join(dir, `${targetId}.lab-run.json`),
  };
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmpPath = `${path}.tmp`;
  await writeFile(tmpPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  await rename(tmpPath, path);
}

/** Writes the authoritative, app-owned copy of the config. */
export async function writeAuthoritativeConfig(
  cfg: TargetConfig,
  root: string = homedir(),
): Promise<void> {
  const { configPath } = appStorePaths(cfg.id, root);
  await writeJson(configPath, cfg);
}

/** Writes the non-authoritative mirror to `<repoPath>/.work/harness-studio.json`. */
export async function writeMirror(cfg: TargetConfig): Promise<void> {
  await writeJson(join(cfg.repoPath, ".work", "harness-studio.json"), cfg);
}

/**
 * Reads and validates the authoritative config for a target.
 *
 * Throws:
 *   Error naming the config path if the file is missing or unreadable, or a
 *   ZodError naming the failing field if its contents are invalid.
 */
export async function readAuthoritativeConfig(
  targetId: string,
  root: string = homedir(),
): Promise<TargetConfig> {
  const { configPath } = appStorePaths(targetId, root);
  let text: string;
  try {
    // The path is a per-user store chosen at runtime, not a project file to trace.
    text = await readFile(/*turbopackIgnore: true*/ configPath, "utf8");
  } catch (error) {
    throw new Error(`Cannot read target config at ${configPath}`, { cause: error });
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new Error(`Invalid JSON in target config at ${configPath}`, { cause: error });
  }
  const cfg = parseTargetConfig(raw);
  if (cfg.id !== targetId) {
    throw new Error(`Target config at ${configPath} has id ${cfg.id}, expected ${targetId}`);
  }
  return cfg;
}

export const runRecordSchema = z.object({
  runId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, "runId must be a slug"),
  startedAt: z.string().min(1),
  /** The job currently or last acting on the run (its start or its stop). */
  jobId: z.string().min(1),
});

/** The lab run this app started; only a recorded run is ever stopped. */
export type RunRecord = z.infer<typeof runRecordSchema>;

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/**
 * Reads the target's lab run record from the app store.
 *
 * Returns:
 *   The record, or `undefined` when none is stored.
 *
 * Throws:
 *   Error naming the record path if it is unreadable, not JSON, or malformed.
 */
export async function readRunRecord(
  targetId: string,
  root: string = homedir(),
): Promise<RunRecord | undefined> {
  const { labRunPath } = appStorePaths(targetId, root);
  let text: string;
  try {
    // The path is a per-user store chosen at runtime, not a project file to trace.
    text = await readFile(/*turbopackIgnore: true*/ labRunPath, "utf8");
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw new Error(`Cannot read lab run record at ${labRunPath}`, { cause: error });
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new Error(`Invalid JSON in lab run record at ${labRunPath}; delete it to reset`, {
      cause: error,
    });
  }
  const parsed = runRecordSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(
      `Invalid lab run record at ${labRunPath}: ${z.prettifyError(parsed.error)}; ` +
        "delete it to reset",
    );
  }
  return parsed.data;
}

/** Writes the target's lab run record to the app store atomically. */
export async function writeRunRecord(
  targetId: string,
  record: RunRecord,
  root: string = homedir(),
): Promise<void> {
  const { labRunPath } = appStorePaths(targetId, root);
  await writeJson(labRunPath, runRecordSchema.parse(record));
}

/** Removes the target's lab run record; a missing record is not an error. */
export async function removeRunRecord(targetId: string, root: string = homedir()): Promise<void> {
  const { labRunPath } = appStorePaths(targetId, root);
  await rm(labRunPath, { force: true });
}
