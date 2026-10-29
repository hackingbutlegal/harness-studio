/**
 * The last sentence of every result record's `limit`: where the check proved what it proved,
 * which depends on how the user runs the harness (`usage`).
 */
import type { UsageMode } from "@/lib/config/studio";

type Target = { studioPath: string; usage: UsageMode };

/** One sentence saying where the check ran and what that means for the user's own sessions. */
export function provedFrom(cfg: Target): string {
  switch (cfg.usage) {
    case "run-from-studio":
      return (
        `Proved from ${cfg.studioPath} with the repo added; start Claude Code there to get the ` +
        "same behaviour."
      );
    case "copy-into-repo":
      return (
        `Proved the copy in ${cfg.studioPath}; a copy you placed in the repo is not verified by ` +
        "this check."
      );
  }
}

/**
 * Appends the `provedFrom` sentence to a check's own limit text.
 *
 * Args:
 *   cfg: The target's studio path and usage mode.
 *   limit: What the check cannot prove, without a trailing period.
 *
 * Returns:
 *   `<limit>. <sentence>`; a limit that already ends with a period keeps one period.
 */
export function limitFrom(cfg: Target, limit: string): string {
  const text = limit.trimEnd().replace(/\.$/, "");
  return `${text}. ${provedFrom(cfg)}`;
}
