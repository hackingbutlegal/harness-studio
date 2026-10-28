import { tokenizeCommand } from "@/lib/adapters/probes";
import { BadRequestError } from "@/lib/api/errors";
import type {
  ContextFilter,
  ContextManagementConfig,
} from "@/lib/components/context-management/config";
import { shellQuote } from "@/lib/components/local-validation/scripts";
import type { TargetConfig } from "@/lib/config/target-config";
import { GIT_GUARD_ENV } from "@/lib/evidence/git";
import { generatedMarker } from "@/lib/generation/header";
import { repoRootLines, STUDIO_ROOT_LINE } from "@/lib/generation/repo-root";

export const NAME = "context-management";

const MARKER_PATTERN = /<!-- \/?harness-studio/;
const LINE_TERMINATORS = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/g;

const EXAMPLE_CONFIG = JSON.stringify({
  filters: [
    {
      name: "errors",
      question: "Which errors did the api log?",
      command: "docker compose logs --no-color api",
      filter: { kind: "grep", pattern: "ERROR|FATAL" },
      predicate: { kind: "contains", text: "ERROR" },
    },
  ],
});

/** A file `plan` writes for one filter. */
export type GeneratedFile = { path: string; content: string };

/**
 * Returns the target's Context Management settings.
 *
 * Throws:
 *   BadRequestError with an example entry when the target config has none.
 */
export function requireConfig(cfg: TargetConfig): ContextManagementConfig {
  const config = cfg.components?.[NAME];
  if (config === undefined) {
    throw new BadRequestError(
      `${NAME}: target "${cfg.id}" has no "${NAME}" entry under components; add one to the ` +
        "target config and confirm it again (POST /api/onboard with confirm), for example " +
        `"components": {"${NAME}": ${EXAMPLE_CONFIG}}`,
    );
  }
  return config;
}

/** The repo-relative filter file: `filters/<name>.jq` or `filters/<name>.grep`. */
export function filterFilePath(filter: ContextFilter): string {
  return `filters/${filter.name}.${filter.filter.kind}`;
}

/** The repo-relative script that runs the noisy command through the filter. */
export function scriptPath(filter: ContextFilter): string {
  return `scripts/filter-${filter.name}.sh`;
}

/**
 * Splits the filter's noisy command into argv, without a shell.
 *
 * Throws:
 *   BadRequestError naming the filter when the command has an unbalanced quote or is empty.
 */
export function commandArgv(filter: ContextFilter): [string, ...string[]] {
  try {
    const [program = "", ...args] = tokenizeCommand(filter.command);
    return [program, ...args];
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new BadRequestError(
      `${NAME}: filter "${filter.name}" command cannot be split into argv (${message}); ` +
        "commands are plain words with balanced quotes",
    );
  }
}

/** The filter file's content: the jq program, or the one-line grep pattern. */
export function filterFileContent(filter: ContextFilter): string {
  const body = filter.filter.kind === "jq" ? filter.filter.expr : filter.filter.pattern;
  return `${body}\n`;
}

/** The filter stage; the filter file is read from the studio folder, beside the script. */
function filterStage(filter: ContextFilter): string {
  const file = `"$STUDIO_ROOT"/${shellQuote(filterFilePath(filter))}`;
  if (filter.filter.kind === "jq") {
    return `jq -c -f ${file}`;
  }
  return `{ grep -E -f ${file} || [ "$?" -eq 1 ]; }`;
}

/**
 * Builds `scripts/filter-<name>.sh`: the command's argv, shell-quoted, run in the repo and
 * piped into the filter file that sits beside the script.
 *
 * Args:
 *   repoPath: The absolute path of the target repo, where the command runs.
 *   filter: The configured filter; its values are inserted as data.
 */
export function filterScript(repoPath: string, filter: ContextFilter): string {
  const lines = [
    "#!/usr/bin/env bash",
    generatedMarker(NAME),
    "set -euo pipefail",
    `# Context Management filter "${filter.name}": runs the noisy command as literal argv and`,
    `# pipes its stdout through ${filterFilePath(filter)}. stderr is not filtered.`,
    ...(filter.filter.kind === "grep"
      ? ["# grep exits 1 when no line matched: that is an empty answer, not an error."]
      : []),
    "# The filter file sits beside this script's folder (the studio folder); the command runs",
    "# in the repo.",
    STUDIO_ROOT_LINE,
    ...repoRootLines(repoPath),
    "# core.fsmonitor is forced off for any git the command or the filter runs in this repo.",
    `export ${GIT_GUARD_ENV.join(" ")}`,
    "# Each word is single-quoted on purpose: it is literal argv, never expanded.",
    "# shellcheck disable=SC2016,SC2088",
    `${commandArgv(filter).map(shellQuote).join(" ")} | ${filterStage(filter)}`,
  ];
  return `${lines.join("\n")}\n`;
}

/** The filter file and the script `plan` writes for one filter. */
export function filterFiles(repoPath: string, filter: ContextFilter): GeneratedFile[] {
  return [
    { path: filterFilePath(filter), content: filterFileContent(filter) },
    { path: scriptPath(filter), content: filterScript(repoPath, filter) },
  ];
}

function text(value: string): string {
  return value.replace(LINE_TERMINATORS, " ");
}

function keepsLine(filter: ContextFilter): string {
  if (filter.filter.kind === "grep") {
    return (
      `- keeps: the lines matching the extended regex \`${text(filter.filter.pattern)}\` ` +
      `(\`${filterFilePath(filter)}\`)`
    );
  }
  return (
    `- keeps: what the jq program in \`${filterFilePath(filter)}\` emits, as compact JSON: ` +
    `\`${text(filter.filter.expr)}\``
  );
}

function answerLine(filter: ContextFilter): string {
  if (filter.predicate.kind === "contains") {
    return `- contains the answer when: the output contains \`${text(filter.predicate.text)}\``;
  }
  return (
    "- contains the answer when: `jq -e` with the test " +
    `\`${text(filter.predicate.test)}\` succeeds on the output`
  );
}

function filterSection(filter: ContextFilter): string[] {
  return [
    `### ${filter.name}`,
    "",
    `- question: ${text(filter.question)}`,
    `- run \`bash ${scriptPath(filter)}\` instead of \`${text(filter.command)}\``,
    keepsLine(filter),
    answerLine(filter),
  ];
}

const USAGE = [
  "These noisy commands have filters that keep only what answers a stated question. Run the",
  "filter script instead of the raw command: it runs the same command from the repo root, as",
  "plain argv without a shell, and pipes its stdout through the filter. stderr is not filtered.",
  "A non-zero exit means the command or the filter failed; what was printed is still filtered.",
];

const CHECK = [
  "### What the check proves",
  "",
  "The live check runs each command once, applies the same filter, and compares the raw and",
  "filtered output. A filter is established when its output is smaller than the raw output and",
  "still satisfies its predicate. That holds for the run that was checked, not for every later",
  "output, and the predicate captures the answer only as far as its text or test does. If the",
  "filtered output does not answer the question, run the raw command and say that you did.",
];

/**
 * Builds the Context Management section for the target's agent instruction file.
 *
 * Args:
 *   config: The component settings. Their values are inserted as plain text.
 *
 * Returns:
 *   Markdown, deterministic for a given `config`, without the surrounding markers.
 *
 * Throws:
 *   BadRequestError if any value contains a harness-studio marker.
 */
export function instructionBody(config: ContextManagementConfig): string {
  const body = [
    "## Context management",
    "",
    ...USAGE,
    "",
    ...config.filters.flatMap((filter) => [...filterSection(filter), ""]),
    ...CHECK,
  ].join("\n");
  if (MARKER_PATTERN.test(body)) {
    throw new BadRequestError(
      `${NAME}: a value in the config contains a harness-studio marker; remove it so the ` +
        "generated marker block stays well-formed",
    );
  }
  return body;
}
