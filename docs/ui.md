# Using the UI

Part of the [Harness Studio](../README.md) documentation. Start the server as described in
[Install and run](install.md), then open the `harness-studio UI:` link from the terminal in a
desktop browser. The page stores the token for that browser tab only and removes it from the
address bar. Without the token the UI is read only; paste the token into the field at the top
to generate or run checks.

## Targets

The start page lists stored targets. Under **Onboard a repo**, enter the repo's absolute path
and choose **Detect settings**. Detection only reads the repo. Then:

- Fill in **Task**: one sentence on what an AI agent should do in the repo. Pick one of the
  examples or write your own; it drives the baseline survey and Memory's first thread.
- Choose **How the studio runs this repo**: a detected compose file, or **No managed runtime**
  when you run it yourself or there is nothing to run.
- Choose under **Where the harness lives** how you will use the studio folder: run Claude Code
  from it with the repo added, or copy approved files into the repo yourself.
- Review the other settings and choose **Save target**.

The form lists the decisions Local Validation will ask for. Readiness probes are optional to
save; Local Validation stays `not-established` until it has all three.

## Build

Open Build from the dashboard's "recommended components are built" line, a component's "Not
built. Open Build." link, or a component's Generate tab. Saving a target also lands here.

The page lists every component in build order with a recommendation (`yes`, `optional` or
`no`) and the reason, a form for each component's settings, a one-click **Use the proposed
settings** for every checked component, and one preview and one write for the chosen
components.

Each settings block has **Propose with Claude**, a bounded read-only Claude Code run (sonnet,
$0.50 cap) that fills the form with values tagged "proposed by Claude" and lists what it read,
assumed and left open, and **Copy prompt** for your own Claude Code session; paste the reply
back into the JSON editor. Nothing is saved until you press **Save settings**.

**Build the harness with Claude** (linked from the dashboard and this page) does all of it in
one run: every recommended component is proposed in build order with the decisions saved so far
in its prompt, valid proposals are saved, and the files are written. The page shows one row per
component as it goes, the spend so far, and the raw log underneath. You then tweak on this
page. See [Guided build](build.md).

## Dashboard

A target's page opens with **How to use this harness** (the mode and the exact command or copy
step) and the single gap to fix first, then every component's state, its gap and its last
check.

- **Retry unresolved** appears once a check has run and something is failed, blocked or not
  established: it re-runs only those checks, plus whatever depends on them, and keeps the
  established results (the report lists them as not re-run). Beside it, a link rebuilds only
  those components with Claude, at the usual per-component cost.
- **Evaluate all** runs the live check of every built component in dependency order and
  writes `<studio>/.work/evaluation-YYYY-MM-DD.md`.
- **Baseline** shows whether Claude Code is available, captures the baseline survey (pick a
  model from the allowed band and a budget), and compares a harnessed re-run against it; the
  comparison lines appear under it and in the report. See [Preserved baseline](baseline.md).
- **Lab** checks, starts or stops the runtime; a target with no managed runtime only supports
  **Check status**.

## Component panel

Each component has four tabs.

- **Learn** says what it solves, lists the decisions to make before generating, and what is
  missing.
- **Generate** starts from an example of the settings for this repo, edits them, previews
  every file change as a diff, and writes the files only when you choose **Write**.
- **Evaluate** runs the live check and shows Observed, Interpreted and Open questions as
  separate sections, plus the limit.
- **Evidence** opens the files the check wrote under `.work/`, including the raw stream of any
  agent run.

Everything the UI shows is read from the app-owned config and the target's `.work/` files, so
the same facts are available without the app. The UI is for desktop browsers; narrow windows
show a notice instead of a layout.
