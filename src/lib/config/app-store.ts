import { readdir, readFile, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import {
  parseTargetConfig,
  TARGET_ID_PATTERN,
  type TargetConfig,
} from "@/lib/config/target-config";
import { writeFileAtomic } from "@/lib/fs/atomic";

export interface AppStorePaths {
  configPath: string;
  /** Used by the mirror-mismatch re-confirmation flow (spec Safety), wired in Plan 2. */
  allowlistPath: string;
  /** Record of the lab run this app started for the target. */
  labRunPath: string;
  /** SHA-256 of each result file this app wrote, keyed by component. */
  resultHashesPath: string;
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
    resultHashesPath: join(dir, `${targetId}.results.json`),
  };
}

/**
 * Lists the ids of every stored target config, sorted.
 *
 * Returns:
 *   Ids whose `<id>.json` sits in the store; an absent store is an empty list.
 */
export async function listTargetIds(root: string = homedir()): Promise<string[]> {
  const dir = join(root, ".harness-studio", "targets");
  let names: string[];
  try {
    // The path is a per-user store chosen at runtime, not a project file to trace.
    names = await readdir(/*turbopackIgnore: true*/ dir);
  } catch (error) {
    if (isMissing(error)) return [];
    throw new Error(`Cannot list target configs in ${dir}`, { cause: error });
  }
  return names
    .filter((name) => name.endsWith(".json"))
    .map((name) => name.slice(0, -".json".length))
    .filter((id) => TARGET_ID_PATTERN.test(id))
    .toSorted();
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await writeFileAtomic(path, `${JSON.stringify(value, null, 2)}\n`);
}

/** Writes the authoritative, app-owned copy of the config. */
export async function writeAuthoritativeConfig(
  cfg: TargetConfig,
  root: string = homedir(),
): Promise<void> {
  const { configPath } = appStorePaths(cfg.id, root);
  await writeJson(configPath, cfg);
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

/**
 * Removes every app-owned file for a target: config, allowlist, lab run record and result
 * hashes. Missing files are fine. Nothing under the repo or the studio folder is touched.
 */
export async function removeTargetFiles(targetId: string, root: string = homedir()): Promise<void> {
  const paths = appStorePaths(targetId, root);
  for (const path of Object.values(paths)) {
    await rm(path, { force: true });
  }
}

const resultHashesSchema = z.record(
  z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  z.string().regex(/^[0-9a-f]{64}$/),
);

/**
 * Reads the hashes of the result files this app wrote for a target.
 *
 * Returns:
 *   Component name to SHA-256 hex; an absent file is an empty record.
 *
 * Throws:
 *   Error naming the file if it is unreadable, not JSON, or malformed.
 */
export async function readResultHashes(
  targetId: string,
  root: string = homedir(),
): Promise<Record<string, string>> {
  const { resultHashesPath } = appStorePaths(targetId, root);
  let text: string;
  try {
    // The path is a per-user store chosen at runtime, not a project file to trace.
    text = await readFile(/*turbopackIgnore: true*/ resultHashesPath, "utf8");
  } catch (error) {
    if (isMissing(error)) return {};
    throw new Error(`Cannot read result hashes at ${resultHashesPath}`, { cause: error });
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new Error(`Invalid JSON in result hashes at ${resultHashesPath}; delete it to reset`, {
      cause: error,
    });
  }
  const parsed = resultHashesSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(
      `Invalid result hashes at ${resultHashesPath}: ${z.prettifyError(parsed.error)}; ` +
        "delete it to reset",
    );
  }
  return parsed.data;
}

/** Records the hash of the result file just written for one component. */
export async function writeResultHash(
  targetId: string,
  component: string,
  hash: string,
  root: string = homedir(),
): Promise<void> {
  const { resultHashesPath } = appStorePaths(targetId, root);
  const hashes = await readResultHashes(targetId, root);
  await writeJson(resultHashesPath, resultHashesSchema.parse({ ...hashes, [component]: hash }));
}
