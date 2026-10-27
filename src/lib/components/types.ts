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

/** Inputs for evaluating a component against a live target. `readFile` takes repo-relative paths. */
export type EvalCtx = {
  cfg: TargetConfig;
  adapter: Adapter;
  run: Runner;
  readFile: (p: string) => Promise<string | null>;
};

/** A harness component: it plans artifacts for a target repo and evaluates them live. */
export type Component = {
  name: string;
  describe(): string;
  plan(ctx: GenCtx): Promise<GenerationPlan>;
  evaluate(ctx: EvalCtx): Promise<ResultRecord>;
};
