import type { OperationalInterfacesConfig } from "@/lib/components/operational-interfaces/config";
import type { Decision } from "@/lib/components/types";
import type { DetectedFacts, TargetConfig } from "@/lib/config/target-config";
import { scriptCommand } from "@/lib/components/package-commands";
import { allDefault } from "@/lib/components/proposal";
import type { Proposal } from "@/lib/components/types";

type Recipe = OperationalInterfacesConfig["commands"][number];

/** The decisions behind named recipes, in the order to make them. */
export function decisions(): readonly Decision[] {
  return [
    {
      question: "Which commands do you keep retyping?",
      why:
        "Each becomes a named recipe the agent and you run the same way. A command that is " +
        "typed once does not earn a recipe.",
    },
    {
      question: "Which of them are safe to run during a live check?",
      why:
        "Only a read-only, harmless command may be marked safe; the check runs those and " +
        "compares their output with the recorded recipe. Anything that writes stays unsafe.",
      default: "none are safe",
    },
    {
      question: "What should the status view show?",
      why:
        "The view reads the same .work/ files the studio reads, so the UI and the files never " +
        "disagree. It is generated; you decide only whether to keep an existing justfile.",
    },
  ];
}

const SCRIPT_RECIPES = [
  { script: "test", description: "Run the test suite", safe: true },
  { script: "lint", description: "Run the linter", safe: true },
  { script: "typecheck", description: "Check types", safe: true },
  { script: "build", description: "Build the app", safe: false },
] as const;

function logsRecipe(cfg: TargetConfig): Recipe {
  return {
    name: "logs",
    command: `${cfg.containerEngine} compose logs --tail 100`,
    description: "Last 100 lines from every container",
    safe: true,
  };
}

/**
 * Example recipes: a build and a test run marked safe. With the `compose` adapter it adds a
 * log tail; without a managed runtime there are no containers to read, so it does not.
 * Local Validation's `status`, `readiness` and `stop` recipes are always generated.
 */
function defaultSettings(cfg: TargetConfig): OperationalInterfacesConfig {
  const test = {
    name: "test",
    command: "pnpm test",
    description: "Run the test suite",
    safe: true,
  };
  const build = { name: "build", command: "pnpm build", description: "Build the app" };
  if (cfg.orchestration.adapter !== "compose") {
    return { commands: [test, build] };
  }
  return { commands: [test, logsRecipe(cfg), build] };
}

/** One recipe per matching package.json script, in the order test, lint, typecheck, build. */
function scriptRecipes(facts: DetectedFacts): Recipe[] {
  const recipes: Recipe[] = [];
  for (const { script, description, safe } of SCRIPT_RECIPES) {
    const command = scriptCommand(facts, script);
    if (command === undefined) continue;
    recipes.push(
      safe ? { name: script, command, description, safe } : { name: script, command, description },
    );
  }
  return recipes;
}

function withLogs(cfg: TargetConfig, recipes: Recipe[]): Recipe[] {
  if (cfg.orchestration.adapter !== "compose") return recipes;
  const buildAt = recipes.findIndex((recipe) => recipe.name === "build");
  const at = buildAt === -1 ? recipes.length : buildAt;
  return [...recipes.slice(0, at), logsRecipe(cfg), ...recipes.slice(at)];
}

/**
 * Proposes a recipe for each of the repo's `test`, `lint`, `typecheck` and `build` scripts,
 * run with the detected package manager; only the read-only ones are marked safe. A recipe's
 * name and command are tagged `detected`; its description and safe flag are the app's choice.
 * With the `compose` adapter a log tail is added before `build`. A repo with none of those
 * scripts, or without detected facts, gets the default example.
 */
export function proposeSettings(cfg: TargetConfig): Proposal {
  const fromScripts = cfg.detected === undefined ? [] : scriptRecipes(cfg.detected);
  if (fromScripts.length === 0) return allDefault(defaultSettings(cfg));
  const commands = withLogs(cfg, fromScripts);
  const proposal = allDefault({ commands });
  commands.forEach((command, index) => {
    if (command.name === "logs") return;
    proposal.sources[`/commands/${index}/name`] = "detected";
    proposal.sources[`/commands/${index}/command`] = "detected";
  });
  return proposal;
}
