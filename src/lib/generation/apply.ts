import { createHash } from "node:crypto";

import type { FileChange } from "@/lib/generation/diff";

/** A reviewed set of changes plus the base content hashes they were planned against. */
export type GenerationPlan = {
  id: string;
  changes: FileChange[];
  baseHashes: Record<string, string>;
};

export type ApplyResult = { applied: string[] } | { refused: string; reason: string };

type Refusal = { ok: false; refused: string; reason: string };
type CurrentContent = { ok: true; current: Map<string, string> } | Refusal;

/** Returns the hex SHA-256 digest of a UTF-8 string. */
export function sha256(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

function planId(changes: FileChange[]): string {
  const sorted = [...changes].sort((x, y) => (x.path < y.path ? -1 : 1));
  return sha256(JSON.stringify(sorted.map((c) => [c.path, c.before, c.after])));
}

function findDuplicatePath(changes: FileChange[]): string | undefined {
  const seen = new Set<string>();
  for (const { path } of changes) {
    if (seen.has(path)) {
      return path;
    }
    seen.add(path);
  }
  return undefined;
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
 *   `baseHashes` has no prototype, so any path string, `__proto__` included, is an
 *   ordinary key.
 *
 * Raises:
 *   Error: If two changes share a path.
 */
export function planChanges(changes: FileChange[]): GenerationPlan {
  const duplicate = findDuplicatePath(changes);
  if (duplicate !== undefined) {
    throw new Error(`cannot plan changes: duplicate path "${duplicate}"`);
  }
  const baseHashes: Record<string, string> = Object.create(null);
  for (const change of changes) {
    baseHashes[change.path] = sha256(change.before ?? "");
  }
  return { id: planId(changes), changes, baseHashes };
}

function checkPlanIntegrity(plan: GenerationPlan): Refusal | undefined {
  const duplicate = findDuplicatePath(plan.changes);
  if (duplicate !== undefined) {
    return { ok: false, refused: plan.id, reason: `plan has duplicate path "${duplicate}"` };
  }
  if (planId(plan.changes) !== plan.id) {
    return { ok: false, refused: plan.id, reason: "plan id mismatch: changes were altered" };
  }
  return undefined;
}

async function readCurrent(
  plan: GenerationPlan,
  readFile: (p: string) => Promise<string | null>,
): Promise<CurrentContent> {
  const current = new Map<string, string>();
  for (const { path } of plan.changes) {
    if (!Object.hasOwn(plan.baseHashes, path)) {
      const reason = `plan ${plan.id} has no base hash for "${path}"`;
      return { ok: false, refused: path, reason };
    }
    const content = (await readFile(path)) ?? "";
    if (sha256(content) !== plan.baseHashes[path]) {
      const reason = `"${path}" changed since plan ${plan.id} was made; regenerate and review again`;
      return { ok: false, refused: path, reason };
    }
    current.set(path, content);
  }
  return { ok: true, current };
}

/**
 * Applies a reviewed plan, refusing if the plan was altered or any base file changed.
 *
 * The plan's id is recomputed from its changes first. Then every base hash is checked
 * before the first write, so a refusal writes nothing. Files whose planned content
 * equals their current content are not written.
 *
 * Args:
 *   plan: The plan produced by `planChanges` and approved by the user.
 *   readFile: Returns a file's current content, or `null` when it is absent.
 *   writeFile: Writes a file's full content. Errors it throws propagate.
 *
 * Returns:
 *   `{ applied }` listing the paths written, or `{ refused, reason }`. For a plan-level
 *   refusal (duplicate paths, or an id that does not match the changes) `refused` is
 *   the plan's id; otherwise it is the first path whose base hash is missing or whose
 *   current content does not match the plan.
 */
export async function applyPlan(
  plan: GenerationPlan,
  readFile: (p: string) => Promise<string | null>,
  writeFile: (p: string, s: string) => Promise<void>,
): Promise<ApplyResult> {
  const result = checkPlanIntegrity(plan) ?? (await readCurrent(plan, readFile));
  if (!result.ok) {
    return { refused: result.refused, reason: result.reason };
  }
  const applied: string[] = [];
  for (const { path, after } of plan.changes) {
    if (result.current.get(path) !== after) {
      await writeFile(path, after);
      applied.push(path);
    }
  }
  return { applied };
}
