# Harness Studio

Local Next.js app that generates Claude harness components for a target repo into the sibling
studio folder `<repo-dir>_studio`, and proves each with a live check. Read `README.md` for
what it does and `docs/development.md` for how it is built. This file is the short version
for an agent editing the code.

## What the app must never do

- Claim a pass it did not observe. A check that cannot observe reports `not-established`. A
  blocked target with a preserved reason is a good result. Observed, interpreted and open
  questions stay in separate lists; `limit` says what the check cannot prove and ends with
  where it was proved from (`src/lib/evidence/limit.ts`).
- Write into the target repo. `cfg.repoPath` is read only (`ctx.readTarget`); every write goes
  to `cfg.studioPath` through `src/lib/api/repo-fs.ts`, and evidence through
  `ctx.writeWorkFile` under `<studio>/.work/`. Never write outside the studio folder, through
  a symlink, or without a plan id. Component tests assert the repo fixture is byte-identical
  after a check; keep that when adding one.
- Run anything the target repo controls. Execution is driven only by the app-owned config in
  `~/.harness-studio/targets/<id>.json`. A generated script on disk is compared with what
  `plan` generates now and refused (`failed`) if it differs. The mirror
  `<studio>/.work/harness-studio.json` is never read back.
- Start an agent run without bounds. Every run goes through `ctx.agent.run` with a task type,
  a model from the band, a budget, a tool list and inline settings. Harness checks run with
  `cwd: studioPath` and `addDirs: [repoPath]`; the baseline survey and settings proposals run
  in the repo read-only. Never add `bypassPermissions`. Never spawn `claude` outside
  `src/lib/agent/claude-runner.ts`, and never spawn `gitnexus` outside
  `src/lib/settings-proposal/code-graph/`.
- Save a settings proposal on its own. A Claude proposal is validated, tagged "proposed by
  Claude" and shown; only Save settings, or the automated build the user started, writes it.
- Spawn the real `claude` in a test. Tests use `fakeHost` / `unavailableHost` from
  `src/lib/agent/fake-runner.ts`, which executes hook commands for real but fakes the model.

## Layout

- `src/lib/components/<name>/` is one component: `config.ts` (zod schema, wired into
  `src/lib/config/target-config.ts`), `settings.ts`, `generate.ts`, `evaluate.ts`, `guide.ts`
  (decisions and example settings), `propose.ts` (what a Claude run reads, field guide, size
  caps, cross-checks), `index.ts`, tests. Register in `src/lib/components/registry.ts`;
  `dependsOn` drives evaluation order and the top gap.
- `src/lib/config/studio.ts` holds the studio path rule and the two usage modes; it has no
  Node imports because the UI imports it. Filesystem checks live in `src/lib/api/studio-dir.ts`.
- `src/lib/agent/` is the only process boundary to Claude Code. `src/lib/baseline/` captures
  and compares the baseline. `src/lib/settings-proposal/` runs one proposal (and its
  `code-graph/` builds the GitNexus index in a shared clone under `<studio>/.code-graph/`);
  `src/lib/auto-build/` chains proposals, saves and the file write as one job.
- `src/lib/api/handlers.ts` and `views.ts` are framework-free; route files under
  `src/app/api/` only parse, authorize and delegate. `gen-context.ts` builds the generation
  context (studio reads, repo reads).
- `src/ui/` holds client components that show only what the config and `.work/` files hold.
- Design spec and plans live outside the repo under `../docs/`; ask for the path if needed.

## Gates (all must pass before a commit)

```bash
pnpm test && pnpm typecheck && pnpm lint && pnpm format:check && pnpm build
```

oxlint: complexity at most 8, at most 100 lines per function, 5 params, no `../` imports.
TypeScript is strict with `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`. oxfmt
also formats Markdown. No new dependencies without a stated reason; everything is pinned.

## Conventions

- Tests sit next to the code as `*.test.ts`, check behavior through public functions, and
  cover error paths. Fake only the process, network and agent boundaries; use `mkdtemp` for
  files, and `src/lib/components/test-world-dirs.ts` for a repo plus its studio folder. When
  a test exists for a path, break the code once to see it fail.
- Docstrings on non-trivial exports say what, args, returns, throws. No commented-out code.
  Errors name the operation, the input and a fix.
- Docs: each component has `docs/components/<name>.md`; shared facts live in `docs/install.md`,
  `docs/ui.md`, `docs/api.md`, `docs/generated-files.md`, `docs/safety.md`,
  `docs/limitations.md`. `README.md` is the short introduction for someone new to harness
  engineering: it links to the docs and does not repeat them. Update docs in the same change
  as the code. Plain language, no superlatives.
- Commits: imperative subject under 72 characters with a `feat:`, `fix:`, `docs:` or `chore:`
  prefix. Work on a branch and open a PR; never push to `main`.
- Claude Code facts that cost real runs to learn (2.1.312): use `--strict-mcp-config` or the
  user's MCP tools make one haiku turn cost about 25 cents; `--bare` refuses an OAuth login,
  so the baseline uses `--safe-mode`; structured output arrives as `structured_output` on the
  result line and the CLI cuts a StructuredOutput call's input at about 4 KiB (4088 characters
  passed, 3967 to 4056 were cut), after which it is retried until the run errors, so a
  schema's caps must bound the whole answer well under that; built-in plugin hooks fire even
  with `--setting-sources ""`, so match generated hook names rather than counting hooks;
  `--restricted` confines file tools to `cwd` plus `--add-dir`, which is how a check running
  from the studio folder still reads the repo; a `Stop` hook fires in `-p` mode (2.1.316), exit
  2 continues the agent with stderr as the reason, the stream carries it as `hook_name: Stop`,
  and an `Edit(<dir>/*)` permission lets `Write` create a file under `dontAsk`; Claude Code
  cuts a skill's listing entry at 1,536 characters (`skillListingMaxDescChars`), not 150.
- GitNexus facts (1.6.12): `analyze` only writes `.gitnexus/` into the directory it indexes,
  so the app indexes a `git clone --shared` of the repo; `--index-only` skips its CLAUDE.md,
  AGENTS.md and skills injection; `query -r` takes an absolute path; resolving the package
  with `createRequire` breaks under Turbopack, so `bin.ts` walks up to `node_modules`.

## Local testing

Build, then start on a spare port so a running dev server is left alone:

```bash
pnpm build && PORT=3100 pnpm exec next start -H 127.0.0.1 -p 3100
```

Read the `harness-studio UI:` link with the token from the output. Test against a scratch
repo, never a real one. Afterwards trash its entry from `~/.harness-studio/targets/`, its
`<repo>_studio` folder, and its line in `~/.gitnexus/registry.json` if the code graph ran.
Agent checks cost real money on the user's account: haiku, under a cent per check; a settings
proposal is about 5 cents on sonnet, and the automated build about 60 cents on sonnet.

## Design Context

### Users

Security engineers and vulnerability researchers, plus engineers new to harness engineering.
They run Harness Studio locally on a desktop browser, point it at a repo they are about to
work on with Claude Code, and want three things: the harness files written, each one proven by
a live check, and a dashboard they can read at a glance (and demo to a room). Context is a
working session, often with real money spent per check, so every number and state must be
trustworthy. Desktop only; narrow screens get a one-line notice.

### Brand Personality

Precise, calm, evidential. The product's stance is "a precise `blocked` is a good result":
it never claims more than it observed. The interface should feel like a measuring instrument,
not a marketing surface. Confidence comes from exactness and restraint, not from emphasis.
Plain language, no superlatives, no urgency cues unless something is actually blocked.

### Aesthetic Direction

**Instrument.** Reference: Vercel's quiet, Linear's density. Anti-references: generic AI dark
mode (cyan-on-black, glowing borders, gradient headings) and consumer SaaS (rounded cards,
hero metrics, pastel illustration).

- **Ground:** cool slate-tinted neutrals. Light default (paper near `#f6f7f9`, ink near
  `#121417`), a true dark theme with the same tint, never pure black or white.
- **Accent:** one signal colour, around `oklch(62% 0.17 250)`, reserved for the single action a
  person takes on a screen. Nothing else is coloured for emphasis.
- **States:** each result keeps its own shape and word (established ■, blocked ▲, failed, not
  established ○, not needed); colour is muted and never the only carrier.
- **Structure:** hairline rules and alignment instead of cards and shadows. Numbered rows,
  tabular columns, eyebrow labels. Do not nest containers.
- **Type:** a grotesque with character for headings and UI (Hanken Grotesk), Geist Mono with
  tabular figures for paths, costs, counts and logs. Not Inter, not system defaults. Mono is for
  data, never a mood.
- **Motion:** transform and opacity only, one decelerating curve, honoured
  `prefers-reduced-motion`. One orchestrated reveal per page beats scattered micro-interactions.
- **Evidence stays visible:** raw logs collapse, never disappear; no progress bar that pretends
  to know a total.

### Design Principles

1. **Show only what was observed.** Every pill, bar and count maps to a persisted fact. No
   decoration that implies knowledge the app does not have.
2. **One accent, one action.** Colour marks the thing to do next; everything else is ink on
   paper. Secondary actions are text links or ghost buttons.
3. **Rules, not boxes.** Hierarchy comes from alignment, spacing rhythm and hairlines, not
   from stacked cards and shadows.
4. **State is shape plus word.** Colour reinforces, never carries. WCAG AA contrast (4.5:1
   text, 3:1 UI), every action keyboard-reachable with a visible focus ring.
5. **Dense and calm.** Fit a whole target on one screen without scrolling noise; generous
   separation between groups, tight spacing within them.
