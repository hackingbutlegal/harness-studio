/** Text for a stored target the app cannot read. */

const STUDIO_FIELDS = ['"studioPath"', '"usage"'];

/**
 * What to show for a target whose stored config is unreadable: a one-line summary and what to
 * do. A config that lacks `studioPath` or `usage` was saved by a version that wrote into the
 * repo, so the raw validation error is replaced with that fact.
 */
export function configErrorText(id: string, error: string): { summary: string; hint: string } {
  if (STUDIO_FIELDS.some((field) => error.includes(field))) {
    return {
      summary: "saved by an earlier version of the app, before the studio folder existed",
      hint:
        "Onboard the repo again from the form below. Files that version wrote under " +
        "<repo>/.work are yours to remove.",
    };
  }
  return {
    summary: error,
    hint: `Fix or remove ~/.harness-studio/targets/${id}.json, then reload.`,
  };
}
