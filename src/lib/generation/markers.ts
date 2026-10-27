const MARKER_PREFIXES = ["<!-- harness-studio:", "<!-- /harness-studio:"];

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function markerPattern(marker: string): RegExp {
  return new RegExp(escapeRegExp(marker), "g");
}

function appendBlock(content: string, block: string): string {
  if (content === "") {
    return `${block}\n`;
  }
  const separator = content.endsWith("\n") ? "\n" : "\n\n";
  return `${content}${separator}${block}\n`;
}

/**
 * Inserts or replaces a component's fenced marker block in an instruction file.
 *
 * The block is `<!-- harness-studio:<component> -->`, the body, then
 * `<!-- /harness-studio:<component> -->`, each on its own line. An existing block is
 * replaced in place; otherwise the block is appended after a blank line. Calling it
 * again with the same body returns the content unchanged. LF line endings are assumed:
 * the block is joined with `\n` whatever the file's existing line endings are.
 *
 * Args:
 *   content: Current file content (empty for a new file).
 *   component: Component name used in the markers, matched exactly.
 *   body: Text placed between the markers. Must not contain any harness-studio marker.
 *
 * Returns:
 *   The updated file content.
 *
 * Raises:
 *   Error: If `body` contains a harness-studio open or close marker prefix (for any
 *     component), or if the component's markers in `content` are malformed: an open
 *     marker without a close marker, a close marker before the open marker, or more
 *     than one block.
 */
export function upsertMarkerBlock(content: string, component: string, body: string): string {
  if (MARKER_PREFIXES.some((prefix) => body.includes(prefix))) {
    throw new Error(
      `marker block body for component "${component}" contains a harness-studio marker ` +
        `("${MARKER_PREFIXES.join('" or "')}"); remove it from the body`,
    );
  }
  const open = `<!-- harness-studio:${component} -->`;
  const close = `<!-- /harness-studio:${component} -->`;
  const block = `${open}\n${body}\n${close}`;
  const span = findBlock(content, component, open, close);
  if (span === undefined) {
    return appendBlock(content, block);
  }
  return content.slice(0, span.start) + block + content.slice(span.end);
}

/**
 * Reports whether a component's marker block is present in an instruction file.
 *
 * Raises:
 *   Error: If the component's markers are malformed, as for `upsertMarkerBlock`.
 */
export function hasMarkerBlock(content: string, component: string): boolean {
  const open = `<!-- harness-studio:${component} -->`;
  const close = `<!-- /harness-studio:${component} -->`;
  return findBlock(content, component, open, close) !== undefined;
}

function findBlock(
  content: string,
  component: string,
  open: string,
  close: string,
): { start: number; end: number } | undefined {
  const opens = [...content.matchAll(markerPattern(open))].map((m) => m.index);
  const closes = [...content.matchAll(markerPattern(close))].map((m) => m.index);
  if (opens.length === 0 && closes.length === 0) {
    return undefined;
  }
  const [start] = opens;
  const [end] = closes;
  if (opens.length !== 1 || closes.length !== 1 || start === undefined || end === undefined) {
    throw new Error(
      `malformed marker block for component "${component}": expected exactly one ` +
        `"${open}" … "${close}" pair, found ${opens.length} open and ${closes.length} close`,
    );
  }
  if (end < start) {
    throw new Error(
      `malformed marker block for component "${component}": "${close}" appears before "${open}"`,
    );
  }
  return { start, end: end + close.length };
}
