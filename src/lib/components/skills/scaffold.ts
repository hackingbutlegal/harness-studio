import { NAME, type Settings } from "@/lib/components/skills/settings";

export const EVAL_PLUGIN_NAME = "harness-studio-skills-eval";
/** Work-relative directory of the throwaway plugin, then of the result and the summary. */
export const PLUGIN_DIR = "skills-eval/plugin";
export const RESULT_FILE = "skills-eval/result.json";
export const CHECK_FILE = "skills-eval/check.json";
export const TRIGGER_CASE = "should-trigger";
export const NO_TRIGGER_CASE = "should-not-trigger";

/** Enough turns for the Skill call; a run that spends them all is a run error, not a failed grader. */
const MAX_TURNS = 3;

export type ScaffoldFile = { rel: string; content: string };

function promptFile(request: string): string {
  return ["---", `max_turns: ${MAX_TURNS}`, "allowed_tools: [Skill]", "---", "", request, ""].join(
    "\n",
  );
}

function triggerGrader(skillName: string): string {
  const pattern = `"skill"\\s*:\\s*"(?:[\\w-]+:)?${skillName}"`;
  return ["---", "type: tool_used", "tool: Skill", `input_match: '${pattern}'`, "---", ""].join(
    "\n",
  );
}

function neverGrader(): string {
  return ["---", "type: tool_used", "tool: Skill", "min: 0", "max: 0", "---", ""].join("\n");
}

/**
 * The files of the throwaway plugin that wraps the generated skill, relative to `.work/`.
 *
 * Args:
 *   settings: The component settings; `name` must already be validated.
 *   skillContent: The exact content of the repo's skill file.
 */
export function scaffoldFiles(settings: Settings, skillContent: string): ScaffoldFile[] {
  const root = PLUGIN_DIR;
  const manifest = `${JSON.stringify({ name: EVAL_PLUGIN_NAME, description: NAME }, null, 2)}\n`;
  return [
    { rel: `${root}/.claude-plugin/plugin.json`, content: manifest },
    { rel: `${root}/skills/${settings.name}/SKILL.md`, content: skillContent },
    { rel: `${root}/evals/${TRIGGER_CASE}/prompt.md`, content: promptFile(settings.shouldTrigger) },
    {
      rel: `${root}/evals/${TRIGGER_CASE}/graders/skill-used.md`,
      content: triggerGrader(settings.name),
    },
    {
      rel: `${root}/evals/${NO_TRIGGER_CASE}/prompt.md`,
      content: promptFile(settings.shouldNotTrigger),
    },
    { rel: `${root}/evals/${NO_TRIGGER_CASE}/graders/skill-unused.md`, content: neverGrader() },
  ];
}

/**
 * The argv for `claude plugin eval`. `--ablation none` keeps the Skill grader in the score:
 * under `with-without` graders marked with-only, including `tool_used: Skill`, become a
 * plugin-fired indicator instead of part of the score.
 */
export function evalArgs(
  settings: Settings,
  paths: { plugin: string; result: string },
  model: string,
): string[] {
  return [
    "plugin",
    "eval",
    paths.plugin,
    "--json",
    paths.result,
    "--trust-plugin",
    "--no-publish",
    "--runs",
    String(settings.runs),
    "--max-cost-usd",
    String(settings.maxCostUsd),
    "--ablation",
    "none",
    "--model",
    model,
  ];
}
