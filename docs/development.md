# Harness Studio development

Part of the [Harness Studio](../README.md) documentation. The `pnpm` scripts are listed in the
README's [Scripts](../README.md#scripts) table.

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
boundary: a fake `Runner` stands in for `docker`, `podman` and `curl`, and real files are
written into `mkdtemp` directories. No test needs Docker or a running target. A production
wiring test drives confirm, plan, apply and evaluate against a temporary git repo and a
temporary store root, faking only container and network calls.

## Adding a component

A component implements `Component` from `src/lib/components/types.ts`:

```ts
type GenCtx = { cfg: TargetConfig; readFile: (p: string) => Promise<string | null> };
type EvalCtx = {
  cfg: TargetConfig;
  adapter: Adapter;
  run: Runner;
  readFile: (p: string) => Promise<string | null>;
  writeWorkFile: (rel: string, content: string) => Promise<string>; // confined to .work/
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
};
```

1. Build `plan` from `FileChange`s with `planChanges` (`src/lib/generation/apply.ts`); use
   `upsertMarkerBlock` for instruction-file sections. `readFile` takes repo-relative paths.
2. Make `evaluate` return a `ResultRecord` with separate `observed`, `interpreted` and
   `openQuestions`, a `limit`, and `targetRevision`. If the check cannot observe the
   condition, return `not-established`.
3. Add the name to `COMPONENT_NAMES` and the object to `COMPONENTS` in
   `src/lib/components/registry.ts`. The API validates `component` against that list, and
   the dashboard and evaluate-all order components by `dependsOn`.
4. Put the component's settings schema in `src/lib/components/<name>/config.ts` and add it
   under `components` in `src/lib/config/target-config.ts`. Execution is driven only by
   these app-owned settings: never run a repo file unless its content equals what `plan`
   generates now.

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
`.work/` files and the app-owned config do not. Pure helpers there have unit tests; the pages
were checked in a browser.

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
    api/                   route files: onboard, plan, apply, lab, evaluate, jobs/[id]
    page.tsx, layout.tsx   start page and shell; targets/[id] and targets/[id]/[component] pages
  lib/
    api/                   handlers, JSON/HTTP mapping, lab actions, SSE stream, repo-confined fs
    adapters/              Adapter interface, compose and no-runtime adapters, readiness probes
    components/            Component interface, registry, local-validation
    config/                TargetConfig schema and the app-owned store under ~/.harness-studio
    evidence/              result record and markdown rendering; process runner, target revision
    fs/                    shared atomic file write
    generation/            marker blocks, unified diffs, content-addressed plan and apply
    jobs/                  in-process job runner with persisted state and subscriptions
    onboarding/            repo walk and draft-config detection
    report/                evaluation summary (dependency order, tuple, top gap) and report
    safety/                session token and request authorization
  ui/                      client components and their pure helpers (API client, token, diff)
```
