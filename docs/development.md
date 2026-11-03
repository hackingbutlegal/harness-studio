# Harness Studio development

Part of the [Harness Studio](../README.md) documentation.

## Scripts

| Script              | Command                    | Purpose                     |
| ------------------- | -------------------------- | --------------------------- |
| `pnpm dev`          | `next dev -H 127.0.0.1`    | Dev server on loopback      |
| `pnpm build`        | `next build`               | Production build            |
| `pnpm start`        | `next start -H 127.0.0.1`  | Serve the build on loopback |
| `pnpm test`         | `vitest run`               | Run the test suite          |
| `pnpm lint`         | `oxlint --deny-warnings .` | Lint; any warning fails     |
| `pnpm format`       | `oxfmt .`                  | Format in place             |
| `pnpm format:check` | `oxfmt --check .`          | Check formatting            |
| `pnpm typecheck`    | `tsc --noEmit`             | Type check                  |

## Contributing

1. Create a feature branch; do not push to `main`. Open a pull request that describes what the
   diff does.
2. The repo has no CI, so the local gates are the only check. Run them before committing:

   ```bash
   pnpm test && pnpm typecheck && pnpm lint && pnpm format:check && pnpm build
   ```

3. Commit subjects are imperative, at most 72 characters, one logical change per commit, with
   a type prefix as in the history (`feat:`, `fix:`, `docs:`, `chore:`).
4. New behavior comes with tests, including the error paths the code handles. When a test
   exists for a path, break the code once to see it fail.
5. Docs change in the same commit as the code: the component's page under `docs/components/`
   and any shared page that states the fact.
6. By opening a pull request you agree that your contribution is licensed under the MIT
   license in [LICENSE](../LICENSE).

## Toolchain

- **Tests:** vitest, with `*.test.ts` files colocated with the code under `src/`.
- **Lint:** oxlint with the `typescript`, `import` and `unicorn` plugins, the `correctness`
  category as errors, and these rules: cyclomatic complexity at most 8, at most 100 lines per
  function, at most 5 parameters, and no `../` imports (use the `@/` alias for `src/`).
- **Format:** oxfmt, print width 100.
- **Types:** TypeScript with `strict`, `noUncheckedIndexedAccess`,
  `exactOptionalPropertyTypes`, `noImplicitOverride`, `noPropertyAccessFromIndexSignature`,
  `verbatimModuleSyntax` and `isolatedModules`.

## Testing approach

Tests check behavior through the public functions. Fakes sit at the process and filesystem
boundary: a fake `Runner` stands in for `docker`, `podman`, `curl` and `gitnexus`
(`src/lib/settings-proposal/code-graph/fake-gitnexus.ts` plays `analyze` by writing the index
record into its `cwd` and failing outside a git checkout, while real `git` makes the shared
clone, so a wrong `cwd` or an unrefreshed clone shows up in the record), and real files are
written into `mkdtemp` directories. No test needs Docker or a running target. A production
wiring test drives confirm, plan, apply and evaluate against a temporary git repo and a
temporary store root, faking only container and network calls.

## Dependencies

Everything is pinned to an exact version. `gitnexus` is the one runtime dependency that is
spawned rather than imported: the settings proposal prompt needs the flows and symbols a
code graph holds, which the detection facts (package scripts, languages, remote) do not.
Nothing imports it, so `next build` never bundles it; its CLI entry is found on disk by
walking up from the working directory to `node_modules/gitnexus/dist/cli/index.js`
(`src/lib/settings-proposal/code-graph/bin.ts`), never on `PATH` and not through
`require.resolve`, which the Turbopack build rewrites into a module id. The install honors the
repo's `ignore-scripts=true`: its native modules (onnxruntime-node, `@ladybugdb/core`,
tree-sitter grammars) ship prebuilt binaries for darwin arm64 and linux x64, so no build
script needs approving; `pnpm audit --audit-level=moderate` was clean at pin time. Its
license is PolyForm Noncommercial 1.0 (see the README).

## Adding a component

A component implements `Component` from `src/lib/components/types.ts`:

```ts
type GenCtx = {
  cfg: TargetConfig; // cfg.repoPath is read only; cfg.studioPath receives every write
  readFile: (p: string) => Promise<string | null>; // a path under the studio folder
  readTarget: (p: string) => Promise<string | null>; // a path under the repo, read only
};
type EvalCtx = {
  cfg: TargetConfig;
  adapter: Adapter;
  run: Runner;
  readFile: (p: string) => Promise<string | null>; // studio folder
  readTarget: (p: string) => Promise<string | null>; // repo, read only
  writeWorkFile: (rel: string, content: string) => Promise<string>; // confined to <studio>/.work/
  agent: AgentHost; // the user's local Claude Code, governed by the target's model policy
  now: () => Date;
};

type Component = {
  name: string;
  title: string;
  dependsOn: readonly string[];
  evidenceFile: string; // where the handler renders the evidence markdown
  describe(): string; // the panel's Learn text
  missing(ctx: GenCtx): Promise<string[]>; // reads files only; empty means built
  plan(ctx: GenCtx): Promise<GenerationPlan>;
  evaluate(ctx: EvalCtx): Promise<ResultRecord>;
  decisions(): readonly Decision[]; // the questions the user answers before generating
  proposeSettings(cfg: TargetConfig): Proposal; // proposed settings and where each value came from
  propose: ProposeSpec; // what a Claude run reads and how it decides; see src/lib/components/types.ts
};
```

1. Build `plan` from `FileChange`s with `planChanges` (`src/lib/generation/apply.ts`); use
   `upsertMarkerBlock` for instruction-file sections. `readFile` takes paths relative to the
   studio folder, where every planned change lands; `readTarget` takes paths relative to the
   repo, for facts a component needs from it. Nothing a component returns is written to the
   repo. A generated script starts with `REPO_ROOT="<repoPath>"` and `cd "$REPO_ROOT"`, since
   it runs from the studio folder.
2. Make `evaluate` return a `ResultRecord` with separate `observed`, `interpreted` and
   `openQuestions`, a `limit`, and `targetRevision`. If the check cannot observe the
   condition, return `not-established`.
3. Write `decisions()` and `proposeSettings(cfg)` (see [Guiding the user](#guiding-the-user)),
   and `propose.ts`: the expert paragraph, reading plan, field guide, caps (every free string
   needs `maxLength`, every array `maxItems`, so the whole answer stays under the CLI's 4 KiB
   structured-output cut; `schema.test.ts` checks the worst case), code graph concepts and
   cross-checks. `src/lib/settings-proposal/run.ts` is the second example, after the
   baseline, of starting a governed agent run from a handler as a job.
4. Add the name to `COMPONENT_NAMES` and the object to `COMPONENTS` in
   `src/lib/components/registry.ts`. The API validates `component` against that list, and
   the dashboard and evaluate-all order components by `dependsOn`.
5. Put the component's settings schema in `src/lib/components/<name>/config.ts` and add it
   under `components` in `src/lib/config/target-config.ts`. Execution is driven only by
   these app-owned settings: never run a repo file unless its content equals what `plan`
   generates now.

### Guiding the user

The app walks the user through the decisions behind a component before it generates anything.

- `decisions()` returns the ordered questions. Each `Decision` has a `question`, a `why` of one
  or two sentences, optional `options` (shown as chips) and an optional `default` (what the
  studio does when the setting is left out). The Learn tab lists them under "Decide before you
  generate"; onboarding shows Local Validation's list under the Task field. Keep one file,
  `guide.ts`, per component.
- `proposeSettings(cfg)` returns a `Proposal`: `settings`, a complete settings object for this
  target, and `sources`, which maps each leaf's JSON pointer (for example
  `/commands/0/command`) to `detected` (read from the repo) or `default` (the app's own
  choice). `allDefault(settings)` in `src/lib/components/proposal.ts` tags every leaf
  `default`. The Generate tab prefills the editor with `proposal.settings` when nothing is
  saved, and "Reset to example" restores it. Local Validation proposes its readiness list; a
  component with no settings returns `{ settings: undefined, sources: {} }`. Keep the settings
  valid against the component's schema, so saving them unedited is accepted.
- Both are pure and read no files. The target view calls them on every load, and a call that
  throws shows as no decisions and no proposal instead of failing the page.

### Using the agent in `evaluate`

`ctx.agent` is an `AgentHost` (`src/lib/agent/policy.ts`). Call it in this order:

```ts
const available = await ctx.agent.availability(); // { available, version, reason }
if (!available.available) {
  // return a not-established record that names available.reason and the next action
}
const model = ctx.agent.modelFor("harness-check"); // the policy's floor for that task type
const result = await ctx.agent.run({
  purpose: "my-component-check",
  taskType: "harness-check",
  cwd: ctx.cfg.studioPath,
  addDirs: [ctx.cfg.repoPath],
  workDir: join(ctx.cfg.studioPath, ".work"),
  prompt,
  model,
  maxBudgetUsd: 0.25,
  tools: ["Bash"],
  permissionMode: "dontAsk",
  settings: { permissions: { allow: ["Bash(echo:*)"] }, hooks },
});
```

- `availability()` runs no model call. Report an unavailable Claude Code as `not-established`.
- `modelFor(taskType)` picks within the task type's band. `run` throws `PolicyRefusal` when the
  model is outside the band, so take the model from `modelFor` instead of naming one.
- `run` returns the outcome, the models used, cost, tool calls and results, hook events,
  permission denials, and the paths of the raw stream and the telemetry ledger. Check both that
  the stream reported the effect and that it landed on disk, then write both as evidence.
- Pass `settings` inline; they come from app-owned config, never from a file in the target.
- A harness check runs with `cwd: studioPath` and `addDirs: [repoPath]` (`--add-dir`), which
  is the setup `run-from-studio` asks the user to use; the baseline survey and settings
  proposals read the repo with no harness, so they use `cwd: repoPath`. Every run keeps its
  evidence under `<studio>/.work`.

In tests, never start the real `claude`. Use the doubles in `src/lib/agent/fake-runner.ts`:

- `fakeHost(script)` reports Claude Code as available and plays a scripted run: tool calls,
  results and a final text. It really executes the hook commands in `settings.hooks`, so a
  generated hook script is exercised. A PreToolUse hook that exits 2 denies the tool.
- `unavailableHost(reason?)` reports Claude Code as absent and throws if `run` is called, which
  proves an unavailable check never reaches the agent.

## Adding an adapter

An adapter implements `Adapter` from `src/lib/adapters/types.ts`:

```ts
interface Adapter {
  start(cfg: TargetConfig, runId: string, run: Runner): Promise<StartResult>;
  stop(cfg: TargetConfig, runId: string, run: Runner): Promise<void>;
  status(cfg: TargetConfig, run: Runner): Promise<StatusResult>;
  readiness(cfg: TargetConfig, run: Runner): Promise<ProbeResult[]>;
}
```

1. Run every process through the injected `Runner`; label what `start` creates with
   `runLabel(runId)`, and make `stop` touch only resources carrying that label.
2. Add the name to `ADAPTER_NAMES` (`src/lib/adapters/types.ts`) and the adapter to the map in
   `src/lib/adapters/registry.ts`.
3. Local Validation's script generator (`src/lib/components/local-validation/scripts.ts`)
   handles only `compose` and `no-runtime` and throws for other names, so extend it too.

## Architecture and project layout

The UI is client components under `src/ui/` that call the JSON API; they hold no state the
`.work/` files and the app-owned config do not. Pure helpers there have unit tests (for
example `job-stages.ts`, which folds a job's events into the automated build's rows, and
`gap-text.ts`, which strips terminal codes from a gap and shortens it for the register); the
pages were checked in a browser. Every job is shown through `JobPanel` in `job-log.tsx`: the
job's state and elapsed time, the detail line, the page's own content, and the raw log.

Styling is one plain stylesheet, `src/app/globals.css`, with no CSS framework. Every size
resolves to a token declared at its top: type steps of 12, 14, 16, 20, 24, 30 and 36 px with
paired line heights, spacing of 4, 8, 12, 16, 24, 32 and 48 px, and corners of 2, 4 and 6 px.
Colours are OKLCH on a cool slate hue in a light and a dark palette; sections are separated by
hairline rules rather than cards, with a sheet's heading in a left column; one accent colour
is reserved for the primary action on a screen, and every state keeps its own shape and word.
Transitions move only `transform` and `opacity` on one decelerating curve and respect
`prefers-reduced-motion`. The typeface is Hanken Grotesk, with Geist Mono for paths, code,
counts and diffs. The design context behind these choices is in `.impeccable.md`.

Next.js (App Router) route handlers for onboard, plan, apply, lab, evaluate and evaluate-all
are thin: they check the content type, parse JSON, authorize the tier, and delegate to
framework-free handlers in `src/lib/api/handlers.ts` and `src/lib/api/views.ts`. Those take
their side effects (runner, adapters, store, repo files, jobs, clock) as injected
dependencies, which is how the tests run without Docker. The read-tier GET routes
(`targets`, `targets/[id]`, `targets/[id]/file`) go through `handleRead` in
`src/lib/api/http.ts`. The jobs route (`src/app/api/jobs/[id]/route.ts`) is the exception: it
calls the authorization, job stream and job runner functions directly.

```text
src/
  instrumentation.ts       prints the per-launch token and UI link when the server starts
  app/
    api/                   route files: onboard, plan, apply, build/plan, build/apply, lab,
                           evaluate, evaluate-all, baseline, code-graph, settings-proposal,
                           auto-build, jobs/[id], targets (+ /build, /file,
                           /settings-proposal-prompt)
    page.tsx, layout.tsx   start page and shell; targets/[id], targets/[id]/[component],
                           targets/[id]/build and targets/[id]/auto pages
  lib/
    api/                   handlers, JSON/HTTP mapping, lab actions, SSE stream, path-confined fs
                           (repo-fs.ts), gen-context.ts (GenCtx: studio folder writes, repo reads),
                           studio-dir.ts (filesystem checks for the studio folder at confirm)
    adapters/              Adapter interface, compose and no-runtime adapters, readiness probes
    agent/                 the Claude Code runner (stream parser, argv), model policy, run evidence,
                           and the offline double that executes hook commands for real
    baseline/              baseline capture and compare jobs, the survey, the report delta
    components/            Component interface, registry, and one directory per component:
                           local-validation, external-integrations, operational-interfaces,
                           context-management, deterministic-tools, memory, hooks, telemetry,
                           skills, model-routing, security-boundaries
    config/                TargetConfig schema, the app-owned store under ~/.harness-studio, and
                           studio.ts (usage modes, the sibling studio path; no Node imports, so
                           the UI imports it)
    evidence/              result record and markdown rendering; process runner, target revision
    fs/                    shared atomic file write
    generation/            marker blocks, hooks-file merging by identity, unified diffs,
                           content-addressed plan and apply
    jobs/                  in-process job runner with persisted state and subscriptions, and the
                           one-running-job-per-target tracker the baseline and code graph share
    onboarding/            repo walk and draft-config detection
    report/                evaluation summary (dependency order, tuple, top gap) and report
    safety/                session token and request authorization
    settings-proposal/     proposing component settings with Claude Code: envelope, schema caps,
                           validation, prompt, job, and code-graph/ (pinned gitnexus run in a
                           shared clone under <studio>/.code-graph: clone, status, index, query)
    auto-build/            the one-button build: propose every recommended component in order,
                           save what validates, write the files, as one job
  ui/                      client components and their pure helpers (API client, token, diff,
                           studio-usage-text.ts: the mode texts and the commands the dashboard shows)
```
