import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import {
  parseTargetConfig,
  TARGET_ID_PATTERN,
  type TargetConfig,
} from "@/lib/config/target-config";

export interface AppStorePaths {
  configPath: string;
  allowlistPath: string;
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
