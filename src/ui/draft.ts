import { exampleSettings } from "@/lib/components/local-validation/guide";
import { studioPathFor, type UsageMode } from "@/lib/config/studio";
import type { DraftConfig } from "@/lib/onboarding/detect";

const CONFIG_KEYS = [
  "id",
  "repoPath",
  "label",
  "agentInstructionFile",
  "hooksFile",
  "containerEngine",
  "commandAllowlist",
  "readiness",
  "detected",
] as const;

/**
 * The example readiness list for a draft, from the same function the Generate tab uses. Only the
 * container engine is read, so the rest of the config is not needed before the target is saved.
 */
export function readinessExample(draft: DraftConfig): unknown {
  const containerEngine = draft.containerEngine ?? "docker";
  return exampleSettings({ containerEngine });
}

/** Derives a target id slug from the repo folder name, for example `my-app`. */
export function idFromRepoPath(repoPath: string): string {
  const base =
    repoPath
      .replace(/[/\\]+$/, "")
      .split(/[/\\]/)
      .pop() ?? "";
  const slug = base
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/^[-_]+/, "")
    .slice(0, 64);
  return slug === "" ? "target" : slug;
}

/**
 * Turns a detected draft into the JSON the user edits before saving: only config fields, plus
 * an id from the folder name and empty `readiness` and `commandAllowlist` where detection left
 * them out. `task` and `orchestration` are left to the form (see `run-method.ts`), and so are
 * `studioPath` and `usage` (see `withStudio`). Nothing is guessed beyond what detection
 * reported.
 */
export function draftToConfig(draft: DraftConfig, repoPath: string): Record<string, unknown> {
  const filled: Record<string, unknown> = {
    id: idFromRepoPath(repoPath),
    repoPath,
    commandAllowlist: [],
    readiness: [],
  };
  for (const key of CONFIG_KEYS) {
    const value = draft[key];
    if (value !== undefined) filled[key] = value;
  }
  return Object.fromEntries(CONFIG_KEYS.filter((k) => k in filled).map((k) => [k, filled[k]]));
}

/**
 * Lays the studio folder and the chosen usage mode over the edited config. The studio path is
 * the one detection chose, the first free sibling `<repo-dir>_studio`, `_studio_2` and so on,
 * which confirm enforces, so the form shows it and never asks for it.
 */
export function withStudio(
  config: Record<string, unknown>,
  studioPath: string,
  usage: UsageMode,
): Record<string, unknown> {
  return { ...config, studioPath, usage };
}

/** The studio folder detection chose for the draft, or the plain sibling when it said nothing. */
export function studioPathOf(draft: DraftConfig, repoPath: string): string {
  return draft.studioPath ?? studioPathFor(repoPath);
}

/**
 * The id in the edited config text when a stored target already uses it, else undefined.
 * Text that is not a JSON object with a string `id` matches nothing.
 */
export function storedIdIn(text: string, storedIds: string[]): string | undefined {
  try {
    const id = (JSON.parse(text) as { id?: unknown } | null)?.id;
    return typeof id === "string" && storedIds.includes(id) ? id : undefined;
  } catch {
    return undefined;
  }
}
