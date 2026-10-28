import type { Adapter } from "@/lib/adapters/types";
import type { AgentHost } from "@/lib/agent/policy";
import type { TargetConfig } from "@/lib/config/target-config";
import type { ResultRecord } from "@/lib/evidence/record";
import type { GenerationPlan } from "@/lib/generation/apply";
import type { Runner } from "@/lib/evidence/git";

/** Inputs for planning a component's generated files. `readFile` takes repo-relative paths. */
export type GenCtx = {
  cfg: TargetConfig;
  /** Reads a file under the studio folder, where generated files live; null when absent. */
  readFile: (p: string) => Promise<string | null>;
  /** Reads a file under the target repo, which the app never writes; null when absent. */
  readTarget: (p: string) => Promise<string | null>;
};

/** Inputs for evaluating a component against a live target; `readFile` takes repo paths. */
export type EvalCtx = {
  cfg: TargetConfig;
  adapter: Adapter;
  run: Runner;
  /** Reads a file under the studio folder (generated files, `.work/`); null when absent. */
  readFile: (p: string) => Promise<string | null>;
  /** Reads a file under the target repo, which the app never writes; null when absent. */
  readTarget: (p: string) => Promise<string | null>;
  /**
   * Writes evidence under `<studio>/.work/`. `rel` is relative to `.work/` (for example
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

/**
 * Where a proposed value came from: a fact detected in the repo, the app's default, or a
 * Claude Code run that read the repo (shown as "proposed by Claude", never saved on its own).
 */
export type ProposalSource = "detected" | "default" | "agent";

/** Proposed settings plus the source of each leaf; keys are JSON pointers like `/commands/0/command`. */
export type Proposal = { settings: unknown; sources: Record<string, ProposalSource> };

/**
 * Checks on settings a Claude run proposed that the zod schema cannot express; each is a pure
 * function over the settings, the target config and a repo-confined `exists`.
 */
export const CROSS_CHECK_IDS = [
  "script-exists",
  "path-exists",
  "probe-matches-pattern",
  "probe-type-exists",
  "loopback-host",
  "safe-looks-mutating",
  "jq-needs-json",
  "github-field-known",
  "semgrep-language-known",
  "threads-dir-outside-build",
  "skill-dir-free",
] as const;

export type CrossCheckId = (typeof CROSS_CHECK_IDS)[number];

/** Size caps the proposal prompt states and the structured-output schema enforces. */
export type FieldCap = { maxItems?: number; maxLength?: number; pattern?: string };

/**
 * What a Claude run needs to propose this component's settings the way an engineer who knows
 * the repo would: where to read, how to decide, what each field means, and how big the answer
 * may be. Static data; the prompt is assembled from it plus the target config.
 */
export type ProposeSpec = {
  /** Two to five sentences: what an expert reads first and how they decide. */
  expert: string;
  /** Repo-relative paths or globs to read, in order. */
  readingPlan: readonly string[];
  /** One line per settings field: its meaning and limits, not its JSON type. */
  fieldGuide: readonly string[];
  /** The caps in words, matching `caps`, for the prompt. */
  capsSentence: string;
  /** Caps by JSON pointer into the settings; `*` matches any array index. */
  caps: Readonly<Record<string, FieldCap>>;
  /** Concepts to look up in the repo's code graph; empty when the graph adds nothing. */
  codeGraphConcepts: readonly string[];
  crossChecks: readonly CrossCheckId[];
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
  /** The decisions the user makes before generating, in the order to make them. */
  decisions(): readonly Decision[];
  /**
   * Proposed settings for this target, shown before any are saved, with the source of each
   * value. Local Validation proposes its readiness list; a component with no settings returns
   * `{ settings: undefined, sources: {} }`.
   */
  proposeSettings(cfg: TargetConfig): Proposal;
  /** What a Claude run needs to propose these settings from the repo; see `ProposeSpec`. */
  propose: ProposeSpec;
};
