# Guided build

Part of the [Harness Studio](../README.md) documentation.

## The Build page

The page is at `/targets/<id>/build`; `/targets/<id>/build#<component>` opens at one
component. These places link to it:

- The dashboard shows "Build the harness: N of M recommended components built" while a
  recommended (`yes`) component is not built. `summary.build` in the target view carries the
  two numbers.
- A dashboard row for a component that is not built says "Not built. Open Build.".
- A component's Generate tab says "Prefer a form? Open Build."

On the page you read the facts detection found, see each component with its recommendation
and reason, answer its decisions in a form, then preview the chosen components together and
write them. It uses the routes under [The combined plan](#the-combined-plan). A line under the
title names where the files go: the studio folder `<repo-dir>_studio` next to the repo; the
repo is never changed. The dashboard's **How to use this harness** sheet says how to run what
was written (see the README's [What gets generated](../README.md#what-gets-generated)). A line under the
title names where the files go: the studio folder `<repo-dir>_studio` next to the repo; the
repo is never changed. The dashboard's **How to use this harness** sheet says how to run what
was written (see the README's [What gets generated](../README.md#what-gets-generated)).

Every checked component needs saved settings before Preview is enabled. "Use the proposed
settings for N components" saves each checked component's proposal as its settings in one
confirm, so a first harness takes one click before Preview; open a row to change a value
afterwards. The proposal is the same one the row's form starts from, with each field tagged
"detected in the repo" or "default".

Each row also has **Propose with Claude** and **Copy prompt**. The first runs a bounded
read-only Claude Code job (sonnet, $0.50, five minutes) that reads the repo and fills the form
with every field tagged "proposed by Claude", plus what Claude read, assumed and left open in
three separate lists; fields that fail validation are marked. The second puts the same prompt
on the clipboard (or shows it) for your own Claude Code session in the repo (the proposal only
reads the repo, so it runs there, not in the studio folder); paste its whole reply, fences
included, into "Edit as JSON". Neither saves anything: Save settings does.
"Use the proposed settings" applies only the app's own proposals, never Claude's.

`/targets/<id>/auto` is the one-button version: **Build the harness with Claude** runs every
recommended component's proposal in build order (each prompt sees the settings saved so far),
saves what validates, keeps what you already saved, then plans and writes the files into the
studio folder. The page shows the run as one row per component (waiting, proposing, saved,
kept, or left for Build with the reason), the current phase, the spend so far and the elapsed
time, then a summary with "Run the checks"; the raw log stays under it, collapsed. Pick the
model first (opus by default; sonnet is cheaper). Components left as proposals show their
marked fields here afterwards; the dashboard and this page link to it.

In Local Validation's readiness list, each probe's `run` is a choice between a command and a URL; picking one swaps in that kind's fields.

## Recommendation rules

The Build page lists every component in build order, so a component always comes after the
ones it needs. Each entry says whether to include it and why. The rules read the facts
detection stored in the config (`detected`); when there are none, the defaults apply.

| Component             | Include    | When                                                      |
| --------------------- | ---------- | --------------------------------------------------------- |
| External Integrations | `no`       | No `originRemote` and no `slug` in the component settings |
| Deterministic Tools   | `optional` | semgrep is not installed                                  |
| Skills, Model Routing | `optional` | Always                                                    |
| Everything else       | `yes`      | Default                                                   |

The reason text is chosen in this order: Local Validation names the run method (no compose
file, or the compose file path); Operational Interfaces lists the package.json scripts;
Deterministic Tools without semgrep says the check reports not established until it is
installed; External Integrations without a remote says there is no hosted repo; a component
whose dependency is included says "needs <Title>, which is listed above"; anything else says
"default for every target".

## The combined plan

The build preview and write cover every chosen component at once, through
`POST /api/build/plan` and `POST /api/build/apply` (see [the API reference](api.md)).

How the plan is made:

1. The chosen components are put in dependency order (a component comes after the ones in its
   `dependsOn`; ties keep the registry order).
2. Each component plans against the files as the earlier components in the same build would
   leave them. Two components that edit one file, for example `CLAUDE.md`, therefore add their
   marker blocks to one planned change. The `before` of that change is the file on disk in the
   studio folder; a file of the same name in the repo is not read for this.
3. The changes are merged into one content-addressed plan, with a list of the paths each
   component changes.

A component with no saved settings stops the plan before anything is planned, and the error
names it. Local Validation needs no saved settings.

If any file changed on disk between preview and write, the whole build is refused and nothing
is written. Preview again to see the new diff. The write result lists the paths relative to
the studio folder. The write result lists the paths relative to
the studio folder.
