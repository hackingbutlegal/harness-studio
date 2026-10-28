const MARKER = "harness-studio: generated";
const MARKER_SCAN_LINES = 5;

/**
 * The comment line every generated shell script and justfile carries near the top.
 *
 * Args:
 *   component: Name of the component that generates the file, for example `local-validation`.
 *
 * Returns:
 *   A one-line `#` comment. Detection reads it back with `hasGeneratedMarker`.
 */
export function generatedMarker(component: string): string {
  return `# ${MARKER} by ${component}; edits are replaced on the next write`;
}

/**
 * Whether the first lines of a file carry the generated marker, so the file belongs to the
 * studio and not to the repo. Onboarding detection skips such files.
 */
export function hasGeneratedMarker(content: string): boolean {
  return content
    .split("\n", MARKER_SCAN_LINES)
    .some((line) => line.startsWith("#") && line.includes(MARKER));
}
