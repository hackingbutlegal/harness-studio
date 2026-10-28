import type { Adapter } from "@/lib/adapters/types";
import type { AgentHost } from "@/lib/agent/policy";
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
  /** The user's local Claude Code, governed by the target's model policy. */
  agent: AgentHost;
  now: () => Date;
};

/** One decision the user makes before generating a component; the Learn tab walks through it. */
export type Decision = {
  question: string;
  /** Why the decision matters for this component, in one or two sentences. */
  why: string;
  /** Named choices when the decision is a pick, in the order to present them. */
  options?: readonly string[];
  /** What the studio does when the user leaves the setting out. */
  default?: string;
};

/** Where a proposed value came from: a fact detected in the repo, or the app's default. */
export type ProposalSource = "detected" | "default";

/** Proposed settings plus the source of each leaf; keys are JSON pointers like `/commands/0/command`. */
export type Proposal = { settings: unknown; sources: Record<string, ProposalSource> };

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
  /** The decisions the user makes before generating, in the order to make them. */
  decisions(): readonly Decision[];
  /**
   * Proposed settings for this target, shown before any are saved, with the source of each
   * value. Local Validation proposes its readiness list; a component with no settings returns
   * `{ settings: undefined, sources: {} }`.
   */
  proposeSettings(cfg: TargetConfig): Proposal;
};
