import type {
  OperationalCommand,
  OperationalInterfacesConfig,
} from "@/lib/components/operational-interfaces/config";
import { oneLine, scriptPath } from "@/lib/components/operational-interfaces/scripts";

const LAB_RECIPES = ["lab-up", "readiness", "stop"];

function invocation(name: string): string {
  return `\`bash ${scriptPath(name)}\` (\`just ${name}\`)`;
}

function commandLines(command: OperationalCommand): string[] {
  const runs =
    command.safe === true
      ? "marked safe, so the live check runs it"
      : "not marked safe, so the live check never runs it";
  return [
    `- ${invocation(command.name)}: ${oneLine(command.description)}`,
    `  - runs \`${oneLine(command.command)}\`; ${runs}`,
  ];
}

function labLine(): string {
  const scripts = LAB_RECIPES.map((name) => `\`${scriptPath(name)}\``).join(", ");
  const recipes = LAB_RECIPES.map((name) => `\`just ${name}\``).join(", ");
  return `- ${recipes} run Local Validation's ${scripts}.`;
}

function recipeSection(settings: OperationalInterfacesConfig): string[] {
  return [
    "Named recipes for commands that are run often. Use a recipe instead of retyping its",
    "command. Each recipe runs from the repo root and execs exactly the argv shown, with no",
    "shell expansion; extra arguments are passed on.",
    "",
    ...settings.commands.flatMap(commandLines),
    `- ${invocation("status")}: the view recipe. It prints one line per component,`,
    "  `<component> <state> <ranAt>`, from `.work/results/*.json`.",
    labLine(),
  ];
}

const SOURCE_OF_TRUTH = [
  "### One source of truth",
  "",
  "The Studio UI and the `.work/` files are two interfaces over one source of truth: the",
  "files. Component results are in `.work/results/*.json` and evidence in",
  "`.work/evidence/*.md`. The UI must never hold data the files do not. Read state from the",
  "files or `bash scripts/status.sh`, not from what the UI showed earlier.",
];

const CHECK_SECTION = [
  "### What the live check proves",
  "",
  "- Every generated recipe still matches the content Harness Studio approved. An edited",
  "  recipe is reported as failed and is not run, so do not edit one: change the command in",
  "  Harness Studio and regenerate.",
  "- The status view prints the state of every component record in `.work/results/`.",
  "- Each command marked safe ran from its recipe and exited 0.",
  "",
  "It does not prove that commands not marked safe work, because they are never run, and it",
  "does not start the target.",
];

/**
 * Builds the Operational Interfaces section for the target's agent instruction file.
 *
 * Args:
 *   settings: The app-owned component config. Its values are inserted as one-line text.
 *
 * Returns:
 *   Markdown, deterministic for its inputs, without the surrounding markers.
 */
export function instructionBody(settings: OperationalInterfacesConfig): string {
  return [
    "## Operational interfaces",
    "",
    ...recipeSection(settings),
    "",
    ...SOURCE_OF_TRUTH,
    "",
    ...CHECK_SECTION,
  ].join("\n");
}
