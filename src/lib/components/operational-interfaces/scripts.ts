import { tokenizeCommand } from "@/lib/adapters/probes";
import { shellQuote } from "@/lib/components/local-validation/scripts";
import type { OperationalCommand } from "@/lib/components/operational-interfaces/config";
import { generatedMarker } from "@/lib/generation/header";
import { repoRootLines } from "@/lib/generation/repo-root";
import { STATUS_VIEW_SNIPPET } from "@/lib/components/operational-interfaces/view";

const COMPONENT = "operational-interfaces";
const HEADER = ["#!/usr/bin/env bash", generatedMarker(COMPONENT), "set -euo pipefail"];
const LINE_BREAKING = /[\p{Cc}\u2028\u2029]/gu;

/** Repo-relative path of the status view recipe. */
export const STATUS_PATH = "scripts/status.sh";

/** Repo-relative path of the generated justfile. */
export const JUSTFILE_PATH = "justfile";

/** First line of every generated justfile. */
export const JUSTFILE_HEADER = generatedMarker(COMPONENT);

/** Local Validation's recipes, which the justfile also names, with their doc comments. */
const LAB_RECIPES: [string, string][] = [
  ["lab-up", "Start your own stack (Local Validation)"],
  ["readiness", "Run the three readiness probes (Local Validation)"],
  ["stop", "Stop the stack you started (Local Validation)"],
];

/** Replaces control characters and line separators with spaces, keeping text on one line. */
export function oneLine(value: string): string {
  return value.replace(LINE_BREAKING, " ");
}

/** Repo-relative path of a command's recipe script. */
export function scriptPath(name: string): string {
  return `scripts/${name}.sh`;
}

function script(lines: string[]): string {
  return `${[...HEADER, ...lines].join("\n")}\n`;
}

/**
 * Builds `scripts/<name>.sh` for one command.
 *
 * The script cds to the repo by its absolute path and execs the argv `tokenizeCommand`
 * makes of the command, each token single-quoted, then `"$@"`. It runs the same argv the
 * app would, with no shell expansion, and exits with the command's own status.
 *
 * Args:
 *   repoPath: The absolute path of the target repo.
 *   command: The configured command; its values are inserted as data.
 *
 * Throws:
 *   Error from `tokenizeCommand` when the command has an unterminated quote or is empty.
 */
export function commandScript(repoPath: string, command: OperationalCommand): string {
  const argv = tokenizeCommand(command.command).map(shellQuote).join(" ");
  return script([
    `# Recipe "${command.name}": ${oneLine(command.description)}`,
    ...repoRootLines(repoPath),
    `exec ${argv} "$@"`,
  ]);
}

/** Builds `scripts/status.sh`, the view recipe over `.work/results/*.json`. */
export function statusScript(): string {
  return script([
    "# View recipe: one line per component, <component> <state> <ranAt>, read from",
    "# .work/results/*.json, the same files the Studio UI reads. It needs Node, which runs",
    "# the studio on this machine.",
    "# .work/ sits beside this script's folder (the studio folder), not in the repo.",
    `cd "$(dirname "$0")/.."`,
    `exec node -e ${shellQuote(STATUS_VIEW_SNIPPET)}`,
  ]);
}

function recipe(doc: string, signature: string, body: string): string[] {
  return ["", `# ${oneLine(doc)}`, `${signature}:`, `    ${body}`];
}

/**
 * Builds the thin `justfile`: one recipe per command script that passes its arguments on,
 * plus `status` and Local Validation's `lab-up`, `readiness` and `stop`. Each recipe only
 * runs `bash scripts/<name>.sh`; the scripts are the interface, this file a convenience.
 */
export function justfile(commands: OperationalCommand[]): string {
  const lines = [
    JUSTFILE_HEADER,
    "# Each recipe runs one script in scripts/. Regenerate it in Harness Studio instead of",
    "# editing it: the live check reports an edited copy as drift.",
    "",
    "set positional-arguments",
  ];
  for (const { name, description } of commands) {
    lines.push(...recipe(description, `${name} *args`, `bash ${scriptPath(name)} "$@"`));
  }
  lines.push(
    ...recipe("Print each component's state from .work/results", "status", `bash ${STATUS_PATH}`),
  );
  for (const [name, doc] of LAB_RECIPES) {
    lines.push(...recipe(doc, name, `bash ${scriptPath(name)}`));
  }
  return `${lines.join("\n")}\n`;
}
