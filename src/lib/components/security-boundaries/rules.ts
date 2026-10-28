import type { SecurityBoundariesConfig } from "@/lib/components/security-boundaries/config";
import {
  ATTRIBUTION_PHRASES,
  FIXED_PROTECTED_PATHS,
} from "@/lib/components/security-boundaries/library";
import { DEFAULT_THREADS_DIR } from "@/lib/components/memory/config";
import { readSettings as readMemorySettings } from "@/lib/components/memory/settings";
import type { TargetConfig } from "@/lib/config/target-config";

/** One rule as the deny script reads it: an id, the kind of check and the data for it. */
export type RoeRule =
  | { id: string; kind: "ai-attribution"; phrases: string[] }
  | { id: string; kind: "egress"; inScopeHosts: string[] }
  | { id: string; kind: "protected-paths"; paths: string[] }
  | {
      id: string;
      kind: "scope-paths";
      /**
       * Writes may go under each entry resolved against the hook's working directory (the
       * studio folder) and against `repoRoot`, since tool inputs name repo files by absolute
       * path when the repo is added with `--add-dir`.
       */
      inScopePaths: string[];
      repoRoot: string;
      /** Studio-folder paths that stay writable whatever the scope: `.work/` and the threads. */
      studioWritable: string[];
    }
  | { id: string; kind: "deny-pattern"; pattern: string; text: string };

/** The studio-folder directories every scope keeps writable: evidence and Memory's threads. */
export function studioWritable(cfg: TargetConfig): string[] {
  const threadsDir = readMemorySettings(cfg)?.threadsDir ?? DEFAULT_THREADS_DIR;
  return [...new Set([".work", threadsDir])];
}

/** The generated `roe-rules.json`. */
export type RoeRules = { version: 1; rules: RoeRule[] };

/** The paths `no-settings-write` protects: the target's hooks file plus the fixed list. */
export function protectedPaths(cfg: TargetConfig): string[] {
  return [...new Set([cfg.hooksFile, ...FIXED_PROTECTED_PATHS])];
}

/**
 * Builds the rules data the deny script enforces.
 *
 * Returns:
 *   Hook-checked library rules in library order, then custom rules that have a
 *   `denyPattern` in config order. Advisory rules are not in it: no hook can check them.
 */
export function buildRules(cfg: TargetConfig, settings: SecurityBoundariesConfig): RoeRules {
  const chosen = new Set<string>(settings.library);
  const rules: RoeRule[] = [];
  if (chosen.has("no-ai-attribution-commit")) {
    rules.push({
      id: "no-ai-attribution-commit",
      kind: "ai-attribution",
      phrases: [...ATTRIBUTION_PHRASES],
    });
  }
  if (chosen.has("egress-allowlist")) {
    rules.push({
      id: "egress-allowlist",
      kind: "egress",
      inScopeHosts: [...settings.scope.inScopeHosts],
    });
  }
  if (chosen.has("no-settings-write")) {
    rules.push({ id: "no-settings-write", kind: "protected-paths", paths: protectedPaths(cfg) });
  }
  if (chosen.has("in-scope-paths-only")) {
    rules.push({
      id: "in-scope-paths-only",
      kind: "scope-paths",
      inScopePaths: [...settings.scope.inScopePaths],
      repoRoot: cfg.repoPath,
      studioWritable: studioWritable(cfg),
    });
  }
  for (const { id, text, denyPattern } of settings.custom ?? []) {
    if (denyPattern !== undefined)
      rules.push({ id, kind: "deny-pattern", pattern: denyPattern, text });
  }
  return { version: 1, rules };
}

/** Renders the rules as the file the script reads: two-space JSON with a final newline. */
export function renderRules(rules: RoeRules): string {
  return `${JSON.stringify(rules, null, 2)}\n`;
}
