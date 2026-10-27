import { createHash } from "node:crypto";

import type { FileChange } from "@/lib/generation/diff";

/** A reviewed set of changes plus the base content hashes they were planned against. */
export type GenerationPlan = {
  id: string;
  changes: FileChange[];
  baseHashes: Record<string, string>;
};

export type ApplyResult = { applied: string[] } | { refused: string; reason: string };

/** Returns the hex SHA-256 digest of a UTF-8 string. */
export function sha256(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

function planId(changes: FileChange[]): string {
  const sorted = [...changes].sort((x, y) => (x.path < y.path ? -1 : 1));
  return sha256(JSON.stringify(sorted.map((c) => [c.path, c.before, c.after])));
}

/**
 * Builds a content-addressed plan from a set of file changes.
 *
 * Args:
 *   changes: One change per path. A `before` of `null` means the file is expected absent.
 *
 * Returns:
 *   A plan whose `baseHashes[path]` is the SHA-256 of `before` (empty when absent) and
 *   whose `id` is the same for the same set of changes regardless of order.
 *
 * Raises:
 *   Error: If two changes share a path.
 */
export function planChanges(changes: FileChange[]): GenerationPlan {
  const baseHashes: Record<string, string> = {};
  for (const change of changes) {
    if (Object.hasOwn(baseHashes, change.path)) {
      throw new Error(`cannot plan changes: duplicate path "${change.path}"`);
    }
    baseHashes[change.path] = sha256(change.before ?? "");
  }
  return { id: planId(changes), changes, baseHashes };
}

async function readCurrent(
  plan: GenerationPlan,
  readFile: (p: string) => Promise<string | null>,
): Promise<Map<string, string> | { refused: string; reason: string }> {
  const current = new Map<string, string>();
  for (const { path } of plan.changes) {
    const expected = plan.baseHashes[path];
    if (expected === undefined) {
      return { refused: path, reason: `plan ${plan.id} has no base hash for "${path}"` };
    }
    const content = (await readFile(path)) ?? "";
    if (sha256(content) !== expected) {
      return {
        refused: path,
        reason: `"${path}" changed since plan ${plan.id} was made; regenerate and review again`,
      };
    }
    current.set(path, content);
  }
  return current;
}

/**
 * Applies a reviewed plan, refusing if any base file changed since planning.
 *
 * Every base hash is checked before the first write, so a refusal writes nothing.
 * Files whose planned content equals their current content are not written.
 *
 * Args:
 *   plan: The plan produced by `planChanges` and approved by the user.
 *   readFile: Returns a file's current content, or `null` when it is absent.
 *   writeFile: Writes a file's full content. Errors it throws propagate.
 *
 * Returns:
 *   `{ applied }` listing the paths written, or `{ refused, reason }` naming the first
 *   path whose current content does not match the plan.
 */
export async function applyPlan(
  plan: GenerationPlan,
  readFile: (p: string) => Promise<string | null>,
  writeFile: (p: string, s: string) => Promise<void>,
): Promise<ApplyResult> {
  const current = await readCurrent(plan, readFile);
  if (!(current instanceof Map)) {
    return current;
  }
  const applied: string[] = [];
  for (const { path, after } of plan.changes) {
    if (current.get(path) !== after) {
      await writeFile(path, after);
      applied.push(path);
    }
  }
  return { applied };
}
