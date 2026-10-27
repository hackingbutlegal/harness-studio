import type {
  OperationalCommand,
  OperationalInterfacesConfig,
} from "@/lib/components/operational-interfaces/config";
import { oneLine, scriptPath } from "@/lib/components/operational-interfaces/scripts";

const LAB_RECIPES = ["lab-up", "readiness", "stop"];

function invocation(name: string, withJust: boolean): string {
  const script = `\`bash ${scriptPath(name)}\``;
  return withJust ? `${script} (\`just ${name}\`)` : script;
}

function commandLines(command: OperationalCommand, withJust: boolean): string[] {
  const runs =
    command.safe === true
      ? "marked safe, so the live check runs it"
      : "not marked safe, so the live check never runs it";
  return [
    `- ${invocation(command.name, withJust)}: ${oneLine(command.description)}`,
    `  - runs \`${oneLine(command.command)}\`; ${runs}`,
  ];
}

function labLine(withJust: boolean): string {
  const scripts = LAB_RECIPES.map((name) => `\`${scriptPath(name)}\``).join(", ");
  if (!withJust) {
    return `- Local Validation's recipes are ${scripts}; run each with \`bash\`.`;
  }
  const recipes = LAB_RECIPES.map((name) => `\`just ${name}\``).join(", ");
  return `- ${recipes} run Local Validation's ${scripts}.`;
}

function recipeSection(
  settings: OperationalInterfacesConfig,
  repoJustfile: string | null,
): string[] {
  const withJust = repoJustfile === null;
  const note =
    repoJustfile === null
      ? []
      : [
          "",
          `The repo has its own \`${oneLine(repoJustfile)}\`, so Harness Studio did not ` +
            "generate a justfile; run the scripts with `bash`.",
        ];
  return [
    "Named recipes for commands that are run often. Use a recipe instead of retyping its",
    "command. Each recipe runs from the repo root and execs exactly the argv shown, with no",
    "shell expansion; extra arguments are passed on.",
    "",
    ...settings.commands.flatMap((command) => commandLines(command, withJust)),
    `- ${invocation("status", withJust)}: the view recipe. It prints one line per component,`,
    "  `<component> <state> <ranAt>`, from `.work/results/*.json`.",
    labLine(withJust),
    ...note,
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
 *   repoJustfile: Path of a justfile the repo owns, so none was generated; `null` otherwise.
 *
 * Returns:
 *   Markdown, deterministic for its inputs, without the surrounding markers.
 */
export function instructionBody(
  settings: OperationalInterfacesConfig,
  repoJustfile: string | null,
): string {
  return [
    "## Operational interfaces",
    "",
    ...recipeSection(settings, repoJustfile),
    "",
    ...SOURCE_OF_TRUTH,
    "",
    ...CHECK_SECTION,
  ].join("\n");
}
