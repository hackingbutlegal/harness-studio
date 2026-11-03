/**
 * One accent, one action: the pen-filled `.button` marks the single thing to do next on a
 * screen, and every other button is quiet. These helpers decide which one that is where the
 * answer depends on page state.
 */

/** The class of a button: pen-filled when it is the action to take next, quiet otherwise. */
export function buttonClass(next: boolean): string {
  return next ? "button" : "button button--quiet";
}

export type BuildAccent = "proposals" | "preview" | "write";

/**
 * Which Build-page action is pen-filled. Proposals wait to be accepted first, then the
 * preview is next, and once a preview is on screen writing it is.
 */
export function buildAccent(pending: number, previewed: boolean): BuildAccent {
  if (pending > 0) return "proposals";
  return previewed ? "write" : "preview";
}
