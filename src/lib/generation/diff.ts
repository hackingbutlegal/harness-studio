import { createTwoFilesPatch } from "diff";

/** A planned write to one file in the target repo. `before: null` means the file is absent. */
export type FileChange = { path: string; before: string | null; after: string };

/**
 * Renders a change as a unified diff for review.
 *
 * Args:
 *   change: The planned change. A `before` of `null` is diffed from empty and shown
 *     with `/dev/null` as the old file, marking it as a creation.
 *
 * Returns:
 *   The unified diff text with `a/<path>` and `b/<path>` file names.
 */
export function buildDiff(change: FileChange): string {
  const oldName = change.before === null ? "/dev/null" : `a/${change.path}`;
  return createTwoFilesPatch(oldName, `b/${change.path}`, change.before ?? "", change.after);
}
