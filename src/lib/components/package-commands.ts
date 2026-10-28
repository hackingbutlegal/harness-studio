import type { DetectedFacts } from "@/lib/config/target-config";

/** The package manager to run scripts with; npm when none was detected. */
export function managerOf(facts: DetectedFacts): "pnpm" | "npm" | "yarn" {
  return facts.packageManager === "none" ? "npm" : facts.packageManager;
}

/**
 * Returns the command that runs a package.json script with the detected package manager,
 * or `undefined` when the repo has no script of that name or no package manager was
 * detected (git could not list files, or no lock file); callers then use their defaults.
 */
export function scriptCommand(facts: DetectedFacts, script: string): string | undefined {
  if (facts.packageManager === "none") return undefined;
  if (!Object.hasOwn(facts.packageScripts, script)) return undefined;
  const manager = managerOf(facts);
  if (script === "test" || manager !== "npm") return `${manager} ${script}`;
  return `npm run ${script}`;
}
