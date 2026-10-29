/** Component titles for the UI, so dependency lines name components as the user sees them. */

/** The titles of `names`, in order; a name with no title is shown as is. */
export function titlesFor(
  components: readonly { name: string; title: string }[],
  names: readonly string[],
): string[] {
  return names.map((name) => components.find((c) => c.name === name)?.title ?? name);
}
