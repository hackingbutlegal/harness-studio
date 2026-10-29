import { join, posix } from "node:path";

import type {
  OperationalCommand,
  OperationalInterfacesConfig,
} from "@/lib/components/operational-interfaces/config";
import { scriptPath, STATUS_PATH } from "@/lib/components/operational-interfaces/scripts";
import {
  expectedViewLine,
  RESULT_COMPONENTS,
  viewFields,
} from "@/lib/components/operational-interfaces/view";
import type { EvalCtx } from "@/lib/components/types";
import { GIT_GUARD_ENV, type RunResult } from "@/lib/evidence/git";
import type { ComponentState, ResultRecord } from "@/lib/evidence/record";

const EVIDENCE_DIR = "operational-interfaces";
const MAX_OUTPUT_CHARS = 500;
const SPAWN_FAILED = /^spawn env E[A-Z]+/;
const SPAWN_NOT_FOUND = /^spawn env ENOENT/;
const TIMEOUT_CODE = 124;
const NOT_FOUND_CODE = 127;
const PRECEDENCE: readonly ComponentState[] = [
  "failed",
  "blocked",
  "not-established",
  "established",
];

/** How long one recipe may run before the runner kills it. */
const RUN_TIMEOUT_MS = 30_000;

/** A result record before `component`, `ranAt` and `targetRevision` are stamped on it. */
export type Outcome = Omit<ResultRecord, "component" | "ranAt" | "targetRevision">;

/** One component's `.work/results/<component>.json` as read at evaluation time. */
export type ResultFile = { component: string; content: string };

/** What one part of the live check observed, and the state it alone would give. */
type Check = Omit<Outcome, "limit">;

/** A check's state and reading, before what it observed is attached. */
type Verdict = Omit<Check, "observed" | "evidencePaths">;

type Ran = { result: RunResult; output: string; evidencePath: string };

function truncate(text: string): string {
  return text.slice(0, MAX_OUTPUT_CHARS);
}

function transcript(path: string, result: RunResult): string {
  return [
    `$ bash ${path}`,
    `(the approved content, run as: env ${GIT_GUARD_ENV.join(" ")} bash -c <content> ${path})`,
    `exit: ${result.code}`,
    "",
    "--- stdout ---",
    result.stdout,
    "--- stderr ---",
    result.stderr,
    "",
  ].join("\n");
}

/**
 * Runs a recipe's approved content, not the file, so nothing can change between the drift
 * check and the run. `$0` is the recipe's absolute path in the studio folder, where the
 * file lives; the command itself runs in the repo, as a recipe started by hand would. `env`
 * forces `core.fsmonitor` off, so a git the recipe runs never starts a monitor program that
 * the target repo's config names.
 */
async function runApproved(ctx: EvalCtx, path: string, content: string): Promise<Ran> {
  const script = join(ctx.cfg.studioPath, path);
  const result = await ctx.run("env", [...GIT_GUARD_ENV, "bash", "-c", content, script], {
    cwd: ctx.cfg.repoPath,
    timeoutMs: RUN_TIMEOUT_MS,
  });
  const name = posix.basename(path, ".sh");
  const evidencePath = await ctx.writeWorkFile(
    `${EVIDENCE_DIR}/${name}.txt`,
    transcript(path, result),
  );
  const output = [result.stdout.trim(), result.stderr.trim()].filter((s) => s !== "").join("\n");
  return { result, output: truncate(output), evidencePath };
}

function exitNote(result: RunResult): string {
  if (SPAWN_NOT_FOUND.test(result.stderr)) return ", env not found";
  if (SPAWN_FAILED.test(result.stderr)) return ", env could not start";
  if (result.code === TIMEOUT_CODE) return ", timed out";
  if (result.code === NOT_FOUND_CODE) return ", command not found";
  return "";
}

/**
 * A program the run needs is not installed: `env` itself was not found, or the run exited
 * 127 because bash, node or the command's own program is not on the PATH. The check could
 * not observe anything, so this is `not-established`, not a blocker.
 */
function notInstalled(result: RunResult): boolean {
  return result.code === NOT_FOUND_CODE || SPAWN_NOT_FOUND.test(result.stderr);
}

/** Reads every registered component's result file that exists, in registry order. */
export async function readResults(ctx: EvalCtx): Promise<ResultFile[]> {
  const files: ResultFile[] = [];
  for (const component of RESULT_COMPONENTS) {
    const content = await ctx.readFile(`.work/results/${component}.json`);
    if (content !== null) files.push({ component, content });
  }
  return files;
}

/** The view ran to completion: it exits 0, or 1 when it named an unreadable record. */
function viewRan(result: RunResult): boolean {
  return (result.code === 0 || result.code === 1) && !SPAWN_FAILED.test(result.stderr);
}

function viewNotRun(ran: Ran): Verdict {
  const how = `exit ${ran.result.code}${exitNote(ran.result)}`;
  if (notInstalled(ran.result)) {
    return {
      state: "not-established",
      interpreted: [
        `the status view could not run (${how}): a program it needs is not installed or not ` +
          "on the PATH the studio runs with, so it was not compared with .work/results",
      ],
      openQuestions: ["are bash and node on the PATH the studio runs with?"],
      gap: `status view could not run, a program it needs is not installed (${how}): ${ran.output}`,
    };
  }
  return {
    state: "blocked",
    interpreted: [
      `the status view could not run (${how}), so it was not compared with .work/results`,
      "Next permitted action: run `bash scripts/status.sh` by hand to see why, fix what it " +
        "reports, then re-run Evaluate; do not edit the script.",
    ],
    openQuestions: [
      `why did the status view not finish? its full output is in .work/${EVIDENCE_DIR}/status.txt`,
    ],
    gap: `status view could not run (${how}): ${ran.output}`,
  };
}

const NO_RECORDS: Verdict = {
  state: "not-established",
  interpreted: [
    "no component record exists in .work/results yet, so the view had nothing to report and " +
      "its agreement with the files is unproven",
  ],
  openQuestions: ["has Local Validation been evaluated? its record is the first the view shows"],
  gap:
    "no component records in .work/results to compare the status view with; " +
    "evaluate Local Validation first",
};

function unreadableRecords(paths: string[]): Verdict {
  const reasons = paths.map(
    (path) => `result record ${path} is unreadable, so the view cannot be compared with it`,
  );
  return {
    state: "not-established",
    interpreted: reasons,
    openQuestions: [
      `what wrote ${paths.join(", ")}? Evaluate that component again so the studio rewrites ` +
        "its record, then re-run this check",
    ],
    gap: reasons[0] ?? null,
  };
}

function viewAgreement(absent: string[], total: number): Verdict {
  if (absent.length === 0) {
    return {
      state: "established",
      interpreted: [
        "the status view named the state of every component record in .work/results " +
          `(${total}), so it reports the same data the Studio UI reads`,
      ],
      openQuestions: [],
      gap: null,
    };
  }
  const missing = absent.map((line) => JSON.stringify(line)).join(", ");
  return {
    state: "failed",
    interpreted: [`the status view's output does not show what .work/results holds: ${missing}`],
    openQuestions: [
      "why does the view disagree with the files? its full output is in " +
        `.work/${EVIDENCE_DIR}/status.txt`,
    ],
    gap: `status view disagrees with .work/results: its output lacks ${JSON.stringify(absent[0])}`,
  };
}

/** One result file, the line the view should print for it, and whether it is a record. */
type Expected = { path: string; line: string; readable: boolean };

/**
 * Compares the view's output with the readable records. An unreadable file has no state to
 * compare, so the view printing its "unreadable" line proves nothing: when every readable
 * line appears but a file is unreadable, the comparison is `not-established`.
 */
function compareView(expected: Expected[], stdout: string): Verdict {
  const printed = new Set(stdout.split("\n"));
  const readable = expected.filter((file) => file.readable);
  const absent = readable.map(({ line }) => line).filter((line) => !printed.has(line));
  const unreadable = expected.filter((file) => !file.readable).map(({ path }) => path);
  if (absent.length === 0 && unreadable.length > 0) return unreadableRecords(unreadable);
  return viewAgreement(absent, readable.length);
}

/**
 * Runs the approved status view and compares its output with the result files.
 *
 * Args:
 *   ctx: The evaluation context.
 *   content: The approved content of `scripts/status.sh`.
 *   results: The result files read before the view ran.
 *
 * Returns:
 *   `established` when every record's line appears in the output, `failed` when one does
 *   not, `blocked` when the view could not run, `not-established` when a program it needs is
 *   not installed, there was nothing to show, or a result file is unreadable.
 */
export async function viewCheck(
  ctx: EvalCtx,
  content: string,
  results: ResultFile[],
): Promise<Check> {
  const expected: Expected[] = results.map((file) => ({
    path: `.work/results/${file.component}.json`,
    line: expectedViewLine(`${file.component}.json`, file.content),
    readable: viewFields(file.content) !== null,
  }));
  const ran = await runApproved(ctx, STATUS_PATH, content);
  const observed = [
    ...expected.map(({ path, line }) => `${path} holds: ${line}`),
    `status view (bash ${STATUS_PATH}) exit=${ran.result.code}: ${ran.output}`,
  ];
  const evidencePaths = [ran.evidencePath];
  if (!viewRan(ran.result)) return { observed, evidencePaths, ...viewNotRun(ran) };
  if (expected.length === 0) return { observed, evidencePaths, ...NO_RECORDS };
  return { observed, evidencePaths, ...compareView(expected, ran.result.stdout) };
}

function commandVerdict(name: string, ran: Ran): Verdict {
  const exited = `exited ${ran.result.code}${exitNote(ran.result)}`;
  if (ran.result.code === 0) {
    return {
      state: "established",
      interpreted: [`named command ${name} ran from its recipe and exited 0`],
      openQuestions: [],
      gap: null,
    };
  }
  if (notInstalled(ran.result)) {
    return {
      state: "not-established",
      interpreted: [
        `named command ${name} could not run (${exited}): a program it needs is not installed ` +
          "or not on the PATH the studio runs with, so whether the command works is unproven",
      ],
      openQuestions: [`is the program ${name} runs installed on the PATH the studio runs with?`],
      gap:
        `safe command ${name} could not run, a program it needs is not installed ` +
        `(${exited}): ${ran.output}`,
    };
  }
  return {
    state: "blocked",
    interpreted: [
      `named command ${name} ran from its approved recipe and ${exited}; the recipe matches ` +
        "the config, so the failure comes from the command or what it needs",
      `Next permitted action: read the full output in .work/${EVIDENCE_DIR}/${name}.txt, start ` +
        "or repair what the command needs (for example the target, with bash scripts/lab-up.sh), " +
        "then re-run Evaluate; do not edit the recipe.",
    ],
    openQuestions: [`what did ${name} need that was not available when it ran?`],
    gap: `safe command ${name} ${exited}: ${ran.output}`,
  };
}

function commandCheck(name: string, ran: Ran): Check {
  const observed = [
    `safe command ${name} (bash ${scriptPath(name)}) exit=${ran.result.code}: ${ran.output}`,
  ];
  return { observed, evidencePaths: [ran.evidencePath], ...commandVerdict(name, ran) };
}

const NO_SAFE_COMMAND: Check = {
  state: "not-established",
  observed: ["no command is marked safe, so none was run"],
  interpreted: ["no named command was invoked, so the interface is unproven"],
  openQuestions: ["which configured command is read-only and harmless enough to mark safe?"],
  gap: "no named command was invoked, so the interface is unproven; mark a read-only command safe",
  evidencePaths: [],
};

/**
 * Runs each command marked safe from its approved recipe, in config order.
 *
 * Args:
 *   ctx: The evaluation context.
 *   commands: The configured commands.
 *   approved: Returns the approved content of a recipe path.
 *
 * Returns:
 *   One check per safe command (`established` on exit 0, `not-established` when a program
 *   it needs is not installed, otherwise `blocked`), or a single `not-established` check
 *   when no command is marked safe.
 */
export async function commandChecks(
  ctx: EvalCtx,
  commands: OperationalCommand[],
  approved: (path: string) => string,
): Promise<Check[]> {
  const safe = commands.filter((command) => command.safe === true);
  if (safe.length === 0) return [NO_SAFE_COMMAND];
  const checks: Check[] = [];
  for (const { name } of safe) {
    const path = scriptPath(name);
    checks.push(commandCheck(name, await runApproved(ctx, path, approved(path))));
  }
  return checks;
}

function dependencyNotes(results: ResultFile[]): Pick<Check, "interpreted" | "openQuestions"> {
  const file = results.find((r) => r.component === "local-validation");
  const state = file === undefined ? undefined : viewFields(file.content)?.state;
  if (state === "established") return { interpreted: [], openQuestions: [] };
  const why =
    file === undefined
      ? "has no result in .work/results"
      : `is ${state ?? "unreadable in .work/results"}`;
  return {
    interpreted: [
      `Local Validation ${why}, so recipes that need the running target are unproven; this ` +
        "check does not start the target",
    ],
    openQuestions: [
      "which named commands need the running target? they stay unproven until Local " +
        "Validation is established and this check runs again",
    ],
  };
}

const LIMIT =
  "recipes were compared with what the app-owned config generates, then the status view and " +
  "each safe command ran once at evaluation time; nothing here starts the target";

function limitFor(commands: OperationalCommand[]): string {
  const unrun = commands.filter((command) => command.safe !== true).map(({ name }) => name);
  if (unrun.length === 0) return LIMIT;
  return (
    `${LIMIT}; commands not marked safe (${unrun.join(", ")}) were verified by content only ` +
    "and never run, so whether they work is unproven"
  );
}

/**
 * Combines the checks into one outcome: the worst state wins (failed, then blocked, then
 * not-established), and the gap is the first check in that state's gap.
 *
 * Args:
 *   checks: The view check and the command checks, at least one.
 *   settings: The app-owned component config, for the limit.
 *   results: The result files, for the note on Local Validation's state.
 */
export function combine(
  checks: Check[],
  settings: OperationalInterfacesConfig,
  results: ResultFile[],
): Outcome {
  const state = PRECEDENCE.find((s) => checks.some((c) => c.state === s)) ?? "not-established";
  const dependency = dependencyNotes(results);
  const agentQuestion =
    "does an agent session use these recipes instead of retyping the commands? this check " +
    "does not observe an agent";
  return {
    state,
    observed: checks.flatMap((c) => c.observed),
    interpreted: [...checks.flatMap((c) => c.interpreted), ...dependency.interpreted],
    openQuestions: [
      ...checks.flatMap((c) => c.openQuestions),
      ...dependency.openQuestions,
      ...(state === "established" ? [agentQuestion] : []),
    ],
    limit: limitFor(settings.commands),
    evidencePaths: checks.flatMap((c) => c.evidencePaths),
    gap: checks.find((c) => c.state === state)?.gap ?? null,
  };
}
