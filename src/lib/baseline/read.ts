/**
 * Reads the preserved baseline and its latest comparison back, trusting each only when its
 * hash matches the one this app recorded when it wrote the file.
 */
import type { z } from "zod";

import type { HandlerDeps } from "@/lib/api/handlers";
import {
  BASELINE_DIR,
  BASELINE_FILE,
  COMPARISON_NAME,
  HASH_KEYS,
  baselineRecordSchema,
  comparisonRecordSchema,
  type BaselineRecord,
  type ComparisonRecord,
} from "@/lib/baseline/record";
import type { TargetConfig } from "@/lib/config/target-config";
import { sha256 } from "@/lib/generation/apply";

type ReadDeps = Pick<
  HandlerDeps,
  "assertNoSymlinkParts" | "readRepoFile" | "readResultHashes" | "listDir"
>;

export interface StoredBaseline {
  baseline: BaselineRecord | null;
  comparison: ComparisonRecord | null;
  /** Repo-relative path of the comparison shown, when there is one. */
  comparisonPath: string | null;
  /** Why a file on disk was not trusted, when one was not. */
  error?: string;
}

export const UNVERIFIED_BASELINE =
  "the baseline file was not written by this app, or changed after it was; capture it again";

function parseVerified<T>(text: string, hash: string | undefined, schema: z.ZodType<T>) {
  if (hash === undefined || sha256(text) !== hash) return { error: UNVERIFIED_BASELINE };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { error: "the baseline file is not valid JSON" };
  }
  const parsed = schema.safeParse(raw);
  return parsed.success ? { value: parsed.data } : { error: "the baseline file is malformed" };
}

async function readInside(deps: ReadDeps, cfg: TargetConfig, rel: string): Promise<string | null> {
  await deps.assertNoSymlinkParts(cfg.studioPath, rel);
  return deps.readRepoFile(cfg.studioPath, rel);
}

/**
 * The newest comparison file whose hash matches, scanning newest first, when it was made
 * against `baseline`; an older baseline's comparison is not current.
 */
async function currentComparison(
  deps: ReadDeps,
  cfg: TargetConfig,
  hash: string | undefined,
  baseline: BaselineRecord,
): Promise<Pick<StoredBaseline, "comparison" | "comparisonPath">> {
  const none = { comparison: null, comparisonPath: null };
  if (hash === undefined) return none;
  const names = (await deps.listDir(cfg.studioPath, BASELINE_DIR)) ?? [];
  const candidates = names
    .filter((n) => COMPARISON_NAME.test(n))
    .toSorted()
    .toReversed();
  for (const name of candidates) {
    const path = `${BASELINE_DIR}/${name}`;
    const text = await readInside(deps, cfg, path);
    const parsed = text === null ? null : parseVerified(text, hash, comparisonRecordSchema);
    if (parsed === null || !("value" in parsed)) continue;
    const current = parsed.value.baseline_captured_at === baseline.captured_at;
    return current ? { comparison: parsed.value, comparisonPath: path } : none;
  }
  return none;
}

/**
 * Reads `.work/baseline/baseline.json` and the newest verified comparison.
 *
 * Returns:
 *   The verified records (null when absent or untrusted) and, when a file was present but
 *   not trusted, the reason. A comparison is shown only alongside the verified baseline it
 *   was made against.
 */
export async function readStoredBaseline(
  deps: ReadDeps,
  cfg: TargetConfig,
): Promise<StoredBaseline> {
  const none = { baseline: null, comparison: null, comparisonPath: null };
  try {
    const hashes = await deps.readResultHashes(cfg.id);
    const text = await readInside(deps, cfg, BASELINE_FILE);
    if (text === null) return none;
    const parsed = parseVerified(text, hashes[HASH_KEYS.baseline], baselineRecordSchema);
    if ("error" in parsed) return { ...none, error: parsed.error };
    const hash = hashes[HASH_KEYS.comparison];
    return {
      baseline: parsed.value,
      ...(await currentComparison(deps, cfg, hash, parsed.value)),
    };
  } catch (error) {
    return { ...none, error: error instanceof Error ? error.message : String(error) };
  }
}
