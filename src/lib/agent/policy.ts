/**
 * Model routing: a band (floor, ceiling) per task type, the default pick (the floor, the
 * cheapest acceptable model) and the refusal of any selection outside the band. This is the
 * one seam where the app chooses a model, so it is where the policy is enforced.
 */
import type { TargetConfig } from "@/lib/config/target-config";
import {
  MODEL_ALIASES,
  type AgentRunner,
  type ClaudeAvailability,
  type ModelAlias,
  type PluginEvalRunner,
} from "@/lib/agent/types";

export interface ModelBand {
  floor: ModelAlias;
  ceiling: ModelAlias;
}

export interface TaskRoute {
  /** Slug the app uses to look the band up, for example `harness-check`. */
  type: string;
  /** What the task is, for the policy file and the instruction block. */
  description: string;
  /** Words a researcher would use for this kind of task; advisory guidance only. */
  patterns: string[];
  floor: ModelAlias;
  ceiling: ModelAlias;
}

export interface ModelPolicy {
  default: ModelBand;
  tasks: TaskRoute[];
}

/** Task types the app's own runs use, so every policy answers them. */
export const APP_TASK_TYPES = {
  harnessCheck: "harness-check",
  baselineSurvey: "baseline-survey",
  settingsProposal: "settings-proposal",
} as const;

/** The policy in force when the target has no Model Routing settings. */
export const DEFAULT_POLICY: ModelPolicy = {
  default: { floor: "haiku", ceiling: "sonnet" },
  tasks: [
    {
      type: APP_TASK_TYPES.harnessCheck,
      description: "The studio's own live checks of harness components",
      patterns: ["check", "probe", "verify"],
      floor: "haiku",
      ceiling: "haiku",
    },
    {
      type: APP_TASK_TYPES.baselineSurvey,
      description: "The preserved baseline survey captured at onboarding",
      patterns: ["baseline", "survey"],
      floor: "haiku",
      ceiling: "opus",
    },
    {
      type: APP_TASK_TYPES.settingsProposal,
      description: "Proposing a component's settings from the repo for the user to review",
      patterns: ["propose", "settings"],
      floor: "sonnet",
      ceiling: "opus",
    },
    {
      type: "file-search",
      description: "File search, log triage and inventory questions",
      patterns: ["find", "grep", "list", "where is", "triage"],
      floor: "haiku",
      ceiling: "sonnet",
    },
    {
      type: "exploit-reasoning",
      description: "Reasoning about reachability, control and impact of a candidate flaw",
      patterns: ["exploit", "reachab", "impact", "proof of concept"],
      floor: "sonnet",
      ceiling: "opus",
    },
    {
      type: "disclosure-draft",
      description: "Drafting a handoff or advisory for a human to review and send",
      patterns: ["draft", "advisory", "handoff", "report"],
      floor: "sonnet",
      ceiling: "opus",
    },
  ],
};

/** Position of a model alias in cost order; haiku is 0. */
export function modelRank(model: ModelAlias): number {
  return MODEL_ALIASES.indexOf(model);
}

/** Reports whether `model` lies within the band, inclusive. */
export function withinBand(model: ModelAlias, band: ModelBand): boolean {
  const rank = modelRank(model);
  return rank >= modelRank(band.floor) && rank <= modelRank(band.ceiling);
}

/** The band for a task type: its route, or the policy default when no route names it. */
export function bandFor(policy: ModelPolicy, taskType: string): ModelBand {
  const route = policy.tasks.find((task) => task.type === taskType);
  return route === undefined ? policy.default : { floor: route.floor, ceiling: route.ceiling };
}

/** The model the app picks for a governed task: the band's floor, the cheapest acceptable. */
export function modelFor(policy: ModelPolicy, taskType: string): ModelAlias {
  return bandFor(policy, taskType).floor;
}

/**
 * The target's policy: its Model Routing settings when present, else `DEFAULT_POLICY`.
 * Routes for the app's own task types are added when the settings omit them, so an
 * app-orchestrated run always has a band.
 */
export function policyFromConfig(cfg: TargetConfig): ModelPolicy {
  const entry = cfg.components?.["model-routing"];
  if (entry === undefined) return DEFAULT_POLICY;
  const tasks = [...entry.tasks];
  for (const route of DEFAULT_POLICY.tasks) {
    const isAppType = (Object.values(APP_TASK_TYPES) as string[]).includes(route.type);
    if (isAppType && !tasks.some((task) => task.type === route.type)) tasks.push(route);
  }
  return { default: entry.default, tasks };
}

/** Thrown when a run asks for a model outside its task type's band. */
export class PolicyRefusal extends Error {
  override name = "PolicyRefusal";
}

/**
 * The agent facilities a component gets: availability, the policy, the pick, the run and the
 * plugin eval. Both ways of starting Claude Code go through the policy.
 */
export interface AgentHost {
  availability(): Promise<ClaudeAvailability>;
  policy: ModelPolicy;
  modelFor(taskType: string): ModelAlias;
  /** Runs through the policy: a request whose model is outside its band throws `PolicyRefusal`. */
  run: AgentRunner;
  /** Runs `claude plugin eval` through the policy, with the same refusal as `run`. */
  pluginEval: PluginEvalRunner;
}

function refuseOutsideBand(policy: ModelPolicy, taskType: string, model: ModelAlias): void {
  const band = bandFor(policy, taskType);
  if (withinBand(model, band)) return;
  throw new PolicyRefusal(
    `model ${model} is outside the band for task type ${taskType} ` +
      `(floor ${band.floor}, ceiling ${band.ceiling}); the run was refused`,
  );
}

function governed(runner: AgentRunner, policy: ModelPolicy): AgentRunner {
  return (req, opts) => {
    refuseOutsideBand(policy, req.taskType, req.model);
    return runner(req, opts);
  };
}

function governedEval(pluginEval: PluginEvalRunner, policy: ModelPolicy): PluginEvalRunner {
  return (req) => {
    refuseOutsideBand(policy, req.taskType, req.model);
    return pluginEval(req);
  };
}

/** Binds a runner, an availability check and a plugin-eval runner to one target's policy. */
export function createAgentHost(
  runner: AgentRunner,
  availability: () => Promise<ClaudeAvailability>,
  policy: ModelPolicy,
  pluginEval: PluginEvalRunner,
): AgentHost {
  return {
    availability,
    policy,
    modelFor: (taskType) => modelFor(policy, taskType),
    run: governed(runner, policy),
    pluginEval: governedEval(pluginEval, policy),
  };
}
