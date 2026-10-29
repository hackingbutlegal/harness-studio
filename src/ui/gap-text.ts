/** Gap text as the dashboard shows it: terminal codes removed, one line, capped. */

const ESC = String.fromCharCode(27);
const ANSI = new RegExp(`${ESC}\\[[0-9;?]*[ -/]*[@-~]`, "g");
const SHORT_LIMIT = 160;

/** Removes ANSI escape sequences (colours, cursor moves) that probe output can carry. */
export function cleanGap(text: string): string {
  return text.replaceAll(ANSI, "");
}

/**
 * The first line of a cleaned gap, at most 160 characters, with an ellipsis when cut.
 * The full text stays on the component page.
 */
export function shortGap(text: string): string {
  const first = cleanGap(text).split("\n")[0]?.trim() ?? "";
  if (first.length <= SHORT_LIMIT) return first;
  const cut = first.slice(0, SHORT_LIMIT);
  const space = cut.lastIndexOf(" ");
  return `${space > SHORT_LIMIT / 2 ? cut.slice(0, space) : cut}…`;
}
