/**
 * The status view: a constant Node snippet that prints each component's state from
 * `.work/results/*.json`, and its TypeScript twin that predicts the line the snippet prints
 * for one file, so the live check can compare the view with the files themselves.
 */

/**
 * The components whose `.work/results/<name>.json` the live check reads: the registry's
 * names. Kept here because the registry imports this component; a test keeps them equal.
 */
export const RESULT_COMPONENTS = [
  "local-validation",
  "external-integrations",
  "operational-interfaces",
  "context-management",
  "deterministic-tools",
  "memory",
  "hooks",
  "telemetry",
  "skills",
  "model-routing",
  "security-boundaries",
] as const;

/** What the view prints when `.work/results/` holds no `*.json` file. */
export const NO_RESULTS_LINE =
  "no results: .work/results has no component records yet; run Evaluate in Harness Studio first";

const UNREADABLE = " unreadable: not a result record";
const CONTROL_CHARS = /\p{Cc}/gu;

/**
 * Prints `<component> <state> <ranAt>` for each `.work/results/*.json` in file-name order,
 * `<file> unreadable: not a result record` for a file that is not one (and exits 1), or
 * `NO_RESULTS_LINE`. Control characters become spaces, so each record is one line. Constant
 * text: it reads only files under the current directory and takes no arguments.
 */
export const STATUS_VIEW_SNIPPET = [
  'const fs = require("node:fs");',
  'const dir = ".work/results";',
  'const fields = ["component", "state", "ranAt"];',
  'const clean = (value) => String(value).replace(/\\p{Cc}/gu, " ");',
  "let names = [];",
  'try { names = fs.readdirSync(dir).filter((name) => name.endsWith(".json")).sort(); }',
  'catch (error) { if (error.code !== "ENOENT") { throw error; } }',
  `if (names.length === 0) { console.log(${JSON.stringify(NO_RESULTS_LINE)}); }`,
  "let unreadable = 0;",
  "for (const name of names) {",
  "let record = null;",
  'try { record = JSON.parse(fs.readFileSync(dir + "/" + name, "utf8")); } catch {}',
  'const ok = record !== null && typeof record === "object" &&',
  'fields.every((key) => typeof record[key] === "string");',
  'if (ok) { console.log(fields.map((key) => clean(record[key])).join(" ")); }',
  `else { unreadable += 1; console.log(clean(name) + ${JSON.stringify(UNREADABLE)}); }`,
  "}",
  "process.exitCode = unreadable === 0 ? 0 : 1;",
].join(" ");

/** The fields the view prints for one result record. */
export type ViewFields = { component: string; state: string; ranAt: string };

function clean(value: string): string {
  return value.replace(CONTROL_CHARS, " ");
}

/** Parses JSON, mapping a syntax error to `undefined`: the caller reports it as unreadable. */
function parseJson(content: string): unknown {
  try {
    return JSON.parse(content);
  } catch {
    return undefined;
  }
}

/**
 * Reads the fields the view prints from a result file's content.
 *
 * Returns:
 *   The record's `component`, `state` and `ranAt`, or `null` when the content is not JSON,
 *   not an object, or lacks one of them as a string (the view calls that unreadable).
 */
export function viewFields(content: string): ViewFields | null {
  const value = parseJson(content);
  if (value === null || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const { component, state, ranAt } = record;
  if (typeof component !== "string" || typeof state !== "string") return null;
  return typeof ranAt === "string" ? { component, state, ranAt } : null;
}

/**
 * Predicts the line the status view prints for one result file.
 *
 * Args:
 *   fileName: The file's name inside `.work/results/`, for example `local-validation.json`.
 *   content: The file's content.
 *
 * Returns:
 *   The exact line, without its newline.
 */
export function expectedViewLine(fileName: string, content: string): string {
  const fields = viewFields(content);
  if (fields === null) return `${clean(fileName)}${UNREADABLE}`;
  return [fields.component, fields.state, fields.ranAt].map(clean).join(" ");
}
