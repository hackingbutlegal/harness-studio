import { BadRequestError } from "@/lib/api/errors";
import { DEFAULT_THREADS_DIR, type MemoryConfig } from "@/lib/components/memory/config";
import type { TargetConfig } from "@/lib/config/target-config";

export const NAME = "memory";
export const SEED_THREAD = "thr-001";
export const SEED_EVIDENCE = "E-001";

const DEFAULT_ASSESSMENT = "Not assessed yet.";
const DEFAULT_NEXT_ACTION =
  "Run the first atomic check against the isolated target and record it as E-001.";

/** The component's config with defaults applied. */
export type Settings = {
  threadsDir: string;
  question: string;
  assessment: string;
  nextAction: string;
};

/** Repo-relative paths of the files `plan` writes. */
export type MemoryPaths = { index: string; thread: string; evidence: string };

const EXAMPLE = JSON.stringify({
  components: { [NAME]: { threadsDir: DEFAULT_THREADS_DIR, seed: { question: "..." } } },
});

/** Paths of the thread index, the seed thread and its evidence record. */
export function memoryPaths(threadsDir: string): MemoryPaths {
  return {
    index: `${threadsDir}/index.md`,
    thread: `${threadsDir}/${SEED_THREAD}/index.md`,
    evidence: `${threadsDir}/${SEED_THREAD}/evidence/${SEED_EVIDENCE}.md`,
  };
}

/**
 * Reads the component's settings from the app-owned config.
 *
 * Returns:
 *   The settings with defaults applied (the target's task is the seed question), or
 *   `undefined` when the config has no entry.
 */
export function readSettings(cfg: TargetConfig): Settings | undefined {
  const entry: MemoryConfig | undefined = cfg.components?.[NAME];
  if (entry === undefined) return undefined;
  const seed = entry.seed ?? { question: cfg.task };
  return {
    threadsDir: entry.threadsDir ?? DEFAULT_THREADS_DIR,
    question: seed.question,
    assessment: seed.assessment ?? DEFAULT_ASSESSMENT,
    nextAction: seed.nextAction ?? DEFAULT_NEXT_ACTION,
  };
}

/** The message for a config without this component's entry, with an example to copy. */
export function missingConfigMessage(cfg: TargetConfig): string {
  return (
    `${NAME}: target "${cfg.id}" has no components["${NAME}"] config; add an entry (an empty ` +
    `object uses the defaults), for example ${EXAMPLE}`
  );
}

/**
 * Reads the component's settings, refusing a config without them.
 *
 * Throws:
 *   BadRequestError naming the target and showing an example config.
 */
export function requireSettings(cfg: TargetConfig): Settings {
  const settings = readSettings(cfg);
  if (settings === undefined) throw new BadRequestError(missingConfigMessage(cfg));
  return settings;
}
