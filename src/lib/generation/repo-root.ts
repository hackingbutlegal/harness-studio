/**
 * Lines generated scripts use to find the two folders they work with. Scripts live in the
 * studio folder (`<repo>_studio`, or wherever the user copied the bundle), which is Claude
 * Code's working directory; a script that runs something in the target repo must change to
 * it by absolute path, since nothing about the script's own location leads there.
 */

function singleQuoted(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/**
 * Records the script's own parent folder before the script leaves it, so files that live
 * beside the script (filters, rules, `.work/`) stay reachable after `cd "$REPO_ROOT"`.
 */
export const STUDIO_ROOT_LINE = 'STUDIO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"';

/**
 * `REPO_ROOT='<repoPath>'`, for a script that stays in its own folder but names the repo in
 * a command (for example `git -C "$REPO_ROOT"`).
 *
 * Args:
 *   repoPath: The absolute path of the target repo, inserted single-quoted as data.
 */
export function repoRootLine(repoPath: string): string {
  return `REPO_ROOT=${singleQuoted(repoPath)}`;
}

/**
 * The two lines that make the target repo the working directory.
 *
 * Args:
 *   repoPath: The absolute path of the target repo, inserted single-quoted as data.
 *
 * Returns:
 *   `REPO_ROOT='<repoPath>'` then `cd "$REPO_ROOT"`, to place right after `set -euo pipefail`.
 */
export function repoRootLines(repoPath: string): string[] {
  return [repoRootLine(repoPath), 'cd "$REPO_ROOT"'];
}
