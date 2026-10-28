import { exampleSettings } from "@/lib/components/local-validation/guide";
import type { TargetConfig } from "@/lib/config/target-config";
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
] as const;

/**
 * The example readiness list for a draft, from the same function the Generate tab uses. Only the
 * container engine is read, so the rest of the config is not needed before the target is saved.
 */
export function readinessExample(draft: DraftConfig): unknown {
  const containerEngine = draft.containerEngine ?? "docker";
  return exampleSettings({ containerEngine } as TargetConfig);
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
 * them out. `task` and `orchestration` are left to the form (see `run-method.ts`). Nothing is
 * guessed beyond what detection reported.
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
