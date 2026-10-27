import type { Adapter } from "@/lib/adapters/types";
import type { TargetConfig } from "@/lib/config/target-config";
import type { ResultRecord } from "@/lib/evidence/record";
import type { GenerationPlan } from "@/lib/generation/apply";
import type { Runner } from "@/lib/evidence/git";

/** Inputs for planning a component's generated files. `readFile` takes repo-relative paths. */
export type GenCtx = {
  cfg: TargetConfig;
  readFile: (p: string) => Promise<string | null>;
};

/** Inputs for evaluating a component against a live target; `readFile` takes repo paths. */
export type EvalCtx = {
  cfg: TargetConfig;
  adapter: Adapter;
  run: Runner;
  readFile: (p: string) => Promise<string | null>;
  /**
   * Writes evidence under `<repo>/.work/`. `rel` is relative to `.work/` (for example
   * `context/errors.raw.txt`); parent directories are created and symlinks are refused.
   * Returns the absolute path written.
   */
  writeWorkFile: (rel: string, content: string) => Promise<string>;
  now: () => Date;
};

/** A harness component: it plans artifacts for a target repo and evaluates them live. */
export type Component = {
  name: string;
  /** Short display name, for example `Local Validation`. */
  title: string;
  /** Components whose result this one relies on (the spec's dependency graph). */
  dependsOn: readonly string[];
  /** Repo-relative path the handler writes the rendered evidence markdown to. */
  evidenceFile: string;
  describe(): string;
  /**
   * Lists what `plan` would write that the repo lacks, read from disk; empty means built.
   * Must not run processes: the dashboard calls it on every load.
   */
  missing(ctx: GenCtx): Promise<string[]>;
  plan(ctx: GenCtx): Promise<GenerationPlan>;
  evaluate(ctx: EvalCtx): Promise<ResultRecord>;
};
