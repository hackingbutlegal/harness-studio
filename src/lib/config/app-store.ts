import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import { parseTargetConfig, type TargetConfig } from "@/lib/config/target-config";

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
 */
export function appStorePaths(targetId: string, root: string = homedir()): AppStorePaths {
  const dir = join(root, ".harness-studio", "targets");
  return {
    configPath: join(dir, `${targetId}.json`),
    allowlistPath: join(dir, `${targetId}.allowlist.json`),
  };
}

async function writeJson(path: string, dir: string, value: unknown): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

/** Writes the authoritative, app-owned copy of the config. */
export async function writeAuthoritativeConfig(
  cfg: TargetConfig,
  root: string = homedir(),
): Promise<void> {
  const { configPath } = appStorePaths(cfg.id, root);
  await writeJson(configPath, join(root, ".harness-studio", "targets"), cfg);
}

/** Writes the non-authoritative mirror to `<repoPath>/.work/harness-studio.json`. */
export async function writeMirror(cfg: TargetConfig): Promise<void> {
  const dir = join(cfg.repoPath, ".work");
  await writeJson(join(dir, "harness-studio.json"), dir, cfg);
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
    text = await readFile(configPath, "utf8");
  } catch (error) {
    throw new Error(`Cannot read target config at ${configPath}`, { cause: error });
  }
  return parseTargetConfig(JSON.parse(text));
}
