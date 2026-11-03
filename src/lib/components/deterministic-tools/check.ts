import { join } from "node:path";

import type { DeterministicToolsConfig } from "@/lib/components/deterministic-tools/config";
import {
  artifactPaths,
  generatedFiles,
  instructionBody,
  NAME,
  type ArtifactPaths,
} from "@/lib/components/deterministic-tools/generate";
import { buildInventory, type Inventory } from "@/lib/components/deterministic-tools/matches";
import {
  parseSemgrepJson,
  scanArgs,
  type SemgrepOutput,
  type SemgrepResult,
} from "@/lib/components/deterministic-tools/semgrep";
import {
  captureSourceState,
  listed,
  sourceChanges,
  type SourceState,
} from "@/lib/components/deterministic-tools/source";
import type { EvalCtx } from "@/lib/components/types";
import { GIT_GUARD_ENV, type RunResult } from "@/lib/evidence/git";
import type { ComponentState } from "@/lib/evidence/record";
import { upsertMarkerBlock } from "@/lib/generation/markers";

const MAX_OUTPUT_CHARS = 500;
const MAX_LISTED_MATCHES = 20;
const VERSION_TIMEOUT_MS = 30_000;
const REGRESSION_TIMEOUT_MS = 120_000;
const SCAN_TIMEOUT_MS = 600_000;
/** Above this many skipped files the second pass is not attempted (argument length). */
const MAX_NAMED_TARGETS = 500;
const NOT_A_FINDING = "a match is not a finding";

/** The saved comparison, `.work/scans/<id>.json`. */
export type ScanRecord = {
  analysis_status: "complete" | "blocked" | "not-run";
  coverage_complete: boolean;
  /** True when a match was seen; false only for a complete analysis with none; else null. */
  needs_review: boolean | null;
  reason: string;
  matches: Inventory["matches"];
  /** `positions[i]` is where `matches[i]` starts. */
  positions: Inventory["positions"];
  not_scanned: string[];
};

/** How a check ended: the record fields that depend on the outcome. */
export type Outcome = {
  state: ComponentState;
  gap: string | null;
  interpreted: string[];
  openQuestions: string[];
  scan: ScanRecord;
};

/** The running check: inputs plus the observations and evidence paths gathered so far. */
export type CheckRun = {
  ctx: EvalCtx;
  settings: DeterministicToolsConfig;
  paths: ArtifactPaths;
  observed: string[];
  evidencePaths: string[];
};

type ScanRun = { code: number; output: SemgrepOutput; results: SemgrepResult[] };

function truncate(text: string): string {
  return text.slice(0, MAX_OUTPUT_CHARS);
}

function processDetail(res: RunResult): string {
  return truncate((res.stderr || res.stdout).trim());
}

/** An outcome reached before the scan ran, so nothing about the source was analyzed. */
export function notRun(
  state: ComponentState,
  gap: string,
  interpreted: string[],
  openQuestions: string[],
): Outcome {
  return {
    state,
    gap,
    interpreted: [gap, ...interpreted],
    openQuestions,
    scan: {
      analysis_status: "not-run",
      coverage_complete: false,
      needs_review: null,
      reason: gap,
      matches: [],
      positions: [],
      not_scanned: [],
    },
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Names each file whose content differs from the expected one; an unreadable file differs. */
async function differing(ctx: EvalCtx, files: [string, string][]): Promise<string[]> {
  const found: string[] = [];
  for (const [path, content] of files) {
    try {
      if ((await ctx.readFile(path)) !== content) found.push(path);
    } catch (error) {
      found.push(`${path} (unreadable: ${truncate(errorText(error))})`);
    }
  }
  return found;
}

/**
 * Names the instruction file when its marker block is not what `plan()` would write now,
 * including when the file cannot be read or its markers are malformed.
 */
async function markerDrift(run: CheckRun): Promise<string | null> {
  const { ctx, settings } = run;
  const file = ctx.cfg.agentInstructionFile;
  try {
    const instruction = (await ctx.readFile(file)) ?? "";
    const planned = upsertMarkerBlock(instruction, NAME, instructionBody(settings));
    return planned === instruction ? null : `${file} (${NAME} marker block)`;
  } catch (error) {
    return `${file} (${truncate(errorText(error))})`;
  }
}

/** Lists generated files whose content differs from what `plan()` would write now. */
async function driftedFiles(run: CheckRun): Promise<string[]> {
  const drifted = await differing(run.ctx, generatedFiles(run.ctx.cfg.repoPath, run.settings));
  const marker = await markerDrift(run);
  return marker === null ? drifted : [...drifted, marker];
}

async function checkDrift(run: CheckRun): Promise<Outcome | null> {
  const drifted = await driftedFiles(run);
  if (drifted.length === 0) return null;
  run.observed.push(...drifted.map((path) => `drifted: ${path}`));
  return notRun(
    "failed",
    `generated files differ from what plan() produces from the app-owned config: ` +
      `${drifted.join(", ")}; regenerate and apply`,
    ["drifted files were not executed and no scan ran"],
    ["who edited the generated files, and should the change move into the app-owned config?"],
  );
}

async function checkTool(run: CheckRun): Promise<Outcome | null> {
  const { ctx } = run;
  const res = await ctx.run("semgrep", ["--version"], {
    cwd: ctx.cfg.studioPath,
    timeoutMs: VERSION_TIMEOUT_MS,
  });
  if (res.code === 0) {
    run.observed.push(`semgrep --version: ${truncate(res.stdout.trim())}`);
    return null;
  }
  run.observed.push(`semgrep --version exited ${res.code}: ${processDetail(res)}`);
  return notRun(
    "not-established",
    "semgrep is not installed; install it and re-run",
    ["without the tool nothing was scanned, so no inventory exists"],
    [],
  );
}

/**
 * Runs one scan with the rule file named by its absolute path in the studio folder. `cwd`
 * is where `targets` are relative to: the studio folder for the regression cases, which
 * live next to the rule, and the repo for the configured scan roots.
 */
function semgrep(
  run: CheckRun,
  targets: string[],
  cwd: string,
  timeoutMs: number,
): Promise<RunResult> {
  const rule = join(run.ctx.cfg.studioPath, run.paths.rule);
  const args = [...GIT_GUARD_ENV, "semgrep", ...scanArgs(rule, targets)];
  return run.ctx.run("env", args, { cwd, timeoutMs });
}

function regressionError(res: RunResult, problem: string | null, errors: string[]): string {
  if (problem !== null) return `${problem} (exit ${res.code}: ${processDetail(res)})`;
  if (res.code >= 2) return `semgrep exited ${res.code}: ${processDetail(res)}`;
  return `semgrep reported ${errors.length} errors: ${truncate(errors.join("; "))}`;
}

/** A blocked outcome with no inventory: no scan ran, or its result cannot be used. */
function blockedNoInventory(gap: string, next: string, question: string): Outcome {
  const outcome = notRun("blocked", gap, [next], [question]);
  outcome.scan.analysis_status = "blocked";
  return outcome;
}

/** The generated files Semgrep reads: the rule and both regression cases. */
function semgrepInputs(run: CheckRun): [string, string][] {
  const { rule, shouldMatch, shouldNotMatch } = run.paths;
  const inputs = new Set([rule, shouldMatch, shouldNotMatch]);
  const files = generatedFiles(run.ctx.cfg.repoPath, run.settings);
  return files.filter(([path]) => inputs.has(path));
}

/**
 * Reads the rule and both cases again after a scan. Semgrep read them while it ran, so one
 * that differs now means the result may come from a different rule.
 */
async function checkInputsUnchanged(run: CheckRun): Promise<Outcome | null> {
  const changed = await differing(run.ctx, semgrepInputs(run));
  if (changed.length === 0) return null;
  run.observed.push(...changed.map((path) => `changed during the scan: ${path}`));
  return blockedNoInventory(
    `rule or regression files changed during the scan: ${changed.join(", ")}`,
    "Next permitted action: re-run the check while nothing edits the generated files; if " +
      "they no longer match the plan, regenerate and apply first.",
    "what edited the generated Semgrep files while the check ran?",
  );
}

/**
 * The outcome when `writeWorkFile` refuses or fails to save `.work/<rel>`: the file is then
 * missing or left from an earlier run, so nothing may be read from it.
 *
 * Args:
 *   rel: The path relative to `.work/`, as `writeWorkFile` took it.
 *   error: What `writeWorkFile` threw.
 *
 * Returns:
 *   A `not-established` outcome naming the path and the error.
 */
export function unsavedEvidence(rel: string, error: unknown): Outcome {
  const outcome = notRun(
    "not-established",
    `cannot save .work/${rel}: ${truncate(errorText(error))}`,
    [`.work/${rel} is missing or left from an earlier run; do not read this result from it`],
    ["is a directory under .work/ a symlink, or is .work/ not writable?"],
  );
  outcome.scan.analysis_status = "blocked";
  return outcome;
}

type Scan = { targets: string[]; cwd: string; timeoutMs: number; rawWork: string };

/** Runs one scan and saves its raw output; a change to Semgrep's inputs meanwhile blocks. */
async function scanOnce(run: CheckRun, scan: Scan): Promise<RunResult | Outcome> {
  const { targets, cwd, timeoutMs, rawWork } = scan;
  const res = await semgrep(run, targets, cwd, timeoutMs);
  try {
    run.evidencePaths.push(await run.ctx.writeWorkFile(rawWork, res.stdout));
  } catch (error) {
    return unsavedEvidence(rawWork, error);
  }
  return (await checkInputsUnchanged(run)) ?? res;
}

function regressionVerdict(run: CheckRun, output: SemgrepOutput): Outcome | null {
  const { shouldMatch, shouldNotMatch } = run.paths;
  const unscanned = [shouldMatch, shouldNotMatch].filter((p) => !output.scanned.includes(p));
  if (unscanned.length > 0) {
    return blockedNoInventory(
      `semgrep did not scan the regression case ${unscanned.join(", ")}`,
      `Next permitted action: set extensions[0] to an extension Semgrep maps to ` +
        `${run.settings.rule.languages.join(", ")}, then regenerate and apply.`,
      "does the first configured extension belong to the rule's languages?",
    );
  }
  const hits = (path: string) => output.results.filter((r) => r.path === path).length;
  const [matched, wrong] = [hits(shouldMatch), hits(shouldNotMatch)];
  run.observed.push(
    `regression: should-match case matched ${matched} times; ` +
      `should-not-match case matched ${wrong} times`,
  );
  if (matched > 0 && wrong === 0) return null;
  const gap =
    matched === 0
      ? `the rule does not match its should-match case ${shouldMatch}`
      : `the rule matches its should-not-match case ${shouldNotMatch}`;
  return notRun(
    "failed",
    gap,
    ["a rule that fails its own regression cases cannot answer the question; no scan ran"],
    ["do the patterns express the API the question asks about? fix the rule or the cases"],
  );
}

/** Scans the two regression cases, which live in the studio folder next to the rule. */
async function checkRegression(run: CheckRun): Promise<Outcome | null> {
  const { shouldMatch, shouldNotMatch, regressionRawWork } = run.paths;
  const res = await scanOnce(run, {
    targets: [shouldMatch, shouldNotMatch],
    cwd: run.ctx.cfg.studioPath,
    timeoutMs: REGRESSION_TIMEOUT_MS,
    rawWork: regressionRawWork,
  });
  if ("state" in res) return res;
  const parsed = parseSemgrepJson(res.stdout);
  const errors = parsed.ok ? parsed.output.errors : [];
  if (!parsed.ok || res.code >= 2 || errors.length > 0) {
    const problem = parsed.ok ? null : parsed.problem;
    return blockedNoInventory(
      `the regression scan failed: ${regressionError(res, problem, errors)}`,
      `Next permitted action: read .work/${regressionRawWork}, fix the rule in the ` +
        "app-owned config, then regenerate and apply.",
      "is the rule valid Semgrep syntax for its languages?",
    );
  }
  return regressionVerdict(run, parsed.output);
}

/**
 * Scans by name the expected files the first pass did not reach. Semgrep's default ignore
 * list skips directories such as tests/ and mocks/, but a file named on the command line is
 * scanned whatever the ignore rules say, so the merged output covers both passes. A file the
 * second pass still misses (a size limit, an unmapped extension) stays a coverage blocker.
 */
async function rescanSkipped(
  run: CheckRun,
  scan: ScanRun,
  expected: Iterable<string>,
): Promise<Outcome | ScanRun> {
  const scanned = new Set(scan.output.scanned);
  const skipped = [...expected].filter((path) => !scanned.has(path)).sort();
  if (skipped.length === 0 || skipped.length > MAX_NAMED_TARGETS) return scan;
  const rawWork = run.paths.namedRawWork;
  const res = await scanOnce(run, {
    targets: skipped,
    cwd: run.ctx.cfg.repoPath,
    timeoutMs: SCAN_TIMEOUT_MS,
    rawWork,
  });
  if ("state" in res) return res;
  const parsed = parseSemgrepJson(res.stdout);
  if (!parsed.ok) {
    return blockedNoInventory(
      `the named-file scan's output could not be read: ${parsed.problem} ` +
        `(exit ${res.code}: ${processDetail(res)})`,
      `Next permitted action: read .work/${rawWork} and the error above, then re-run.`,
      "did semgrep time out, run out of memory, or reject a named file?",
    );
  }
  const { output } = parsed;
  run.observed.push(
    `second pass: ${skipped.length} expected files the first scan skipped (ignore rules) ` +
      `were scanned by name; semgrep exited ${res.code}; ${output.results.length} matches, ` +
      `${output.errors.length} errors, ${output.scanned.length} files scanned`,
  );
  const merged: SemgrepOutput = {
    version: scan.output.version,
    results: [...scan.output.results, ...output.results],
    errors: [...scan.output.errors, ...output.errors],
    scanned: [...scan.output.scanned, ...output.scanned],
  };
  const code = Math.max(scan.code, res.code);
  return { code, output: merged, results: [...scan.results, ...output.results] };
}

/** Scans the configured roots in the repo, which the check reads and never writes. */
async function runScan(run: CheckRun): Promise<Outcome | ScanRun> {
  const { paths, settings } = run;
  const res = await scanOnce(run, {
    targets: settings.paths,
    cwd: run.ctx.cfg.repoPath,
    timeoutMs: SCAN_TIMEOUT_MS,
    rawWork: paths.rawWork,
  });
  if ("state" in res) return res;
  const parsed = parseSemgrepJson(res.stdout);
  if (!parsed.ok) {
    return blockedNoInventory(
      `the scan's output could not be read: ${parsed.problem} ` +
        `(exit ${res.code}: ${processDetail(res)})`,
      `Next permitted action: read .work/${paths.rawWork} and the error above, then re-run.`,
      "did semgrep time out, run out of memory, or reject a scan root?",
    );
  }
  const { output } = parsed;
  const own = new Set([paths.shouldMatch, paths.shouldNotMatch]);
  const results = output.results.filter((r) => !own.has(r.path));
  run.observed.push(
    `scan: semgrep exited ${res.code}; ${results.length} matches, ` +
      `${output.errors.length} errors, ${output.scanned.length} files scanned`,
  );
  return { code: res.code, output, results };
}

type Evidence = {
  before: SourceState;
  after: { ok: true; state: SourceState } | { ok: false; problem: string };
  scan: ScanRun;
  inventory: { ok: true; inventory: Inventory } | { ok: false; problem: string };
};

/** One reason the analysis is incomplete, with the next permitted action for it. */
type Blocker = { what: string; next: string };

const KEEP_TARGET = "do not edit the target's sources or ignore files";

function sourceBlockers(evidence: Evidence): Blocker[] {
  const { before, after } = evidence;
  const next =
    "Next permitted action: re-run the check while nothing edits the tree (no checkout, " +
    `build or formatter running); ${KEEP_TARGET}.`;
  if (!after.ok) {
    return [{ what: `cannot capture the source state after the scan: ${after.problem}`, next }];
  }
  const changes = sourceChanges(before, after.state);
  return changes.length === 0
    ? []
    : [{ what: `source changed during scanning: ${changes.join("; ")}`, next }];
}

function scanBlockers(evidence: Evidence, rawPath: string): Blocker[] {
  const { scan, inventory } = evidence;
  const next =
    `Next permitted action: read the errors in ${rawPath}, fix the rule or the scan roots ` +
    `in the app-owned config, regenerate and re-run; ${KEEP_TARGET}.`;
  const found: Blocker[] = [];
  if (scan.code >= 2) found.push({ what: `semgrep exited ${scan.code}`, next });
  const { errors } = scan.output;
  if (errors.length > 0) {
    const what = `semgrep reported ${errors.length} errors: ${truncate(errors.join("; "))}`;
    found.push({ what, next });
  }
  if (!inventory.ok) {
    found.push({ what: `cannot read the matched expressions: ${inventory.problem}`, next });
  }
  return found;
}

function coverageBlockers(skipped: string[], absent: string[]): Blocker[] {
  const found: Blocker[] = [];
  if (skipped.length > 0) {
    found.push({
      what: `${skipped.length} expected files were not scanned: ${listed(skipped)}`,
      next:
        "Next permitted action: find why Semgrep skipped each file (an ignore rule such as " +
        "tests/ or *_test.go, a .semgrepignore, a size limit, or an extension the rule's " +
        "languages do not cover), then add the file itself to paths in the app-owned config " +
        `(named files bypass ignore rules) or record the gap; ${KEEP_TARGET}.`,
    });
  }
  if (absent.length > 0) {
    found.push({
      what: `${absent.length} tracked files are missing from the working tree: ${listed(absent)}`,
      next:
        "Next permitted action: if the files belong to the question, ask the repo owner to " +
        "restore them (or widen the sparse checkout) and re-run; otherwise narrow paths in " +
        `the app-owned config or record the gap; ${KEEP_TARGET}.`,
    });
  }
  return found;
}

function matchLines(inventory: Inventory): string[] {
  const lines = inventory.matches.slice(0, MAX_LISTED_MATCHES).map((match, i) => {
    const line = inventory.positions[i]?.line ?? 0;
    return `match: ${match.path}:${line} ${match.api}: ${truncate(match.expression)}`;
  });
  const rest = inventory.matches.length - MAX_LISTED_MATCHES;
  return rest > 0 ? [...lines, `... and ${rest} more matches in the scan record`] : lines;
}

function reviewLine(count: number): string {
  return count === 0
    ? "no matches: the rule found no instance in the expected files; an absence of " +
        "syntactic matches is not proof the API is absent or safe"
    : `${count} matches need review; ${NOT_A_FINDING}`;
}

function blockedOutcome(found: Blocker[], scan: ScanRecord): Outcome {
  const nextActions = [...new Set(found.map((blocker) => blocker.next))];
  return {
    state: "blocked",
    gap: found[0]?.what ?? null,
    interpreted: [...found.map((blocker) => blocker.what), ...nextActions],
    openQuestions: ["is the blocker in the target (ignore rules, file sizes, edits) or the rule?"],
    scan,
  };
}

function scanRecord(evidence: Evidence, found: Blocker[], notScanned: string[]): ScanRecord {
  const seen = evidence.scan.results.length;
  const complete = found.length === 0;
  const inventory = evidence.inventory.ok
    ? evidence.inventory.inventory
    : { matches: [], positions: [] };
  let needsReview: boolean | null = null;
  if (seen > 0) needsReview = true;
  else if (complete) needsReview = false;
  return {
    analysis_status: complete ? "complete" : "blocked",
    coverage_complete: notScanned.length === 0,
    needs_review: needsReview,
    reason: complete ? reviewLine(seen) : found.map((blocker) => blocker.what).join("; "),
    ...inventory,
    not_scanned: notScanned,
  };
}

/**
 * Classifies a completed scan: blocked on a source change, a scan error, an unreadable
 * match, an expected file Semgrep did not scan, or a tracked file missing from the working
 * tree (deleted, or outside a sparse checkout); otherwise established, whatever the match
 * count, which is recorded for review and never counted as findings.
 */
function classify(run: CheckRun, evidence: Evidence): Outcome {
  const expected = [...evidence.before.files.keys()];
  const scanned = new Set(evidence.scan.output.scanned);
  const skipped = expected.filter((path) => !scanned.has(path)).sort();
  const absent = [...evidence.before.deleted].sort();
  const found = [
    ...sourceBlockers(evidence),
    ...scanBlockers(evidence, `.work/${run.paths.rawWork}`),
    ...coverageBlockers(skipped, absent),
  ];
  const scan = scanRecord(evidence, found, [...skipped, ...absent].sort());
  run.observed.push(...matchLines(scan));
  if (found.length > 0) return blockedOutcome(found, scan);
  const seen = scan.matches.length;
  return {
    state: "established",
    gap: null,
    interpreted: [
      `analysis complete: all ${expected.length} expected files were scanned without errors ` +
        "and the source did not change during the scan",
      reviewLine(seen),
    ],
    openQuestions: [
      seen > 0
        ? "which matches take attacker-controlled input? review each in context"
        : "do the patterns cover every form of the API the question asks about?",
    ],
    scan,
  };
}

function expectedLine(settings: DeterministicToolsConfig, state: SourceState): string {
  const deleted =
    state.deleted.length === 0 ? "" : `; ${state.deleted.length} missing from the working tree`;
  return (
    `expected: ${state.files.size} tracked files ending in ${settings.extensions.join(", ")} ` +
    `under ${settings.paths.join(", ")}${deleted}; HEAD ${state.head}`
  );
}

async function scanAndClassify(run: CheckRun): Promise<Outcome> {
  const { ctx, settings, paths } = run;
  const own = new Set([paths.shouldMatch, paths.shouldNotMatch]);
  const before = await captureSourceState(ctx, settings, own);
  if (!before.ok) {
    return notRun(
      "not-established",
      `cannot enumerate the expected files: ${before.problem}`,
      ["coverage needs the target's git file list"],
      [],
    );
  }
  run.observed.push(expectedLine(settings, before.state));
  if (before.state.files.size === 0 && before.state.deleted.length === 0) {
    return notRun(
      "not-established",
      "no tracked files match the configured paths and extensions, so there is nothing to cover",
      [],
      ["do paths and extensions name where the code the question is about lives?"],
    );
  }
  const regression = await checkRegression(run);
  if (regression !== null) return regression;
  const first = await runScan(run);
  if ("state" in first) return first;
  const scan = await rescanSkipped(run, first, before.state.files.keys());
  if ("state" in scan) return scan;
  const inventory = await buildInventory(ctx, scan.results, before.state.files);
  const after = await captureSourceState(ctx, settings, own);
  return classify(run, { before: before.state, after, scan, inventory });
}

/**
 * Runs the live check for a built component.
 *
 * Args:
 *   ctx: The evaluation context.
 *   settings: The app-owned component config.
 *
 * Returns:
 *   The outcome plus the run, whose `observed` and `evidencePaths` the record carries.
 */
export async function runCheck(
  ctx: EvalCtx,
  settings: DeterministicToolsConfig,
): Promise<{ outcome: Outcome; run: CheckRun }> {
  const run: CheckRun = {
    ctx,
    settings,
    paths: artifactPaths(settings),
    observed: [],
    evidencePaths: [],
  };
  const outcome = (await checkDrift(run)) ?? (await checkTool(run)) ?? (await scanAndClassify(run));
  return { outcome, run };
}
