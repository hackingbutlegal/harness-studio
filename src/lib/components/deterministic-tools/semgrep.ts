/**
 * Semgrep invocation and output parsing.
 *
 * Field names follow Semgrep's output schema (`semgrep_output_v1.atd` in
 * semgrep/semgrep-interfaces): `results[]` with `check_id`, `path`, `start` and `end`
 * positions (`line`, `col`, `offset`, the byte offset that defaults to 0 when absent),
 * `errors[]` with `level`, `type` and `message`, and `paths.scanned`.
 */

/**
 * Forces `core.fsmonitor` off for the git calls Semgrep makes in the target repo, the same
 * guard the studio's own git calls use. Passed through `env` so no shell is involved.
 */
export const GIT_GUARD_ENV = [
  "GIT_CONFIG_COUNT=1",
  "GIT_CONFIG_KEY_0=core.fsmonitor",
  "GIT_CONFIG_VALUE_0=false",
];

/**
 * Flags for every scan. `--no-rewrite-rule-ids` keeps `check_id` equal to the declared rule
 * id (Semgrep otherwise prefixes the config file's directory). `--disable-nosem` stops
 * `nosemgrep` comments in the target from hiding a match from the inventory.
 */
export const SCAN_FLAGS = [
  "--json",
  "--metrics=off",
  "--disable-version-check",
  "--no-rewrite-rule-ids",
  "--disable-nosem",
];

/** The `semgrep` arguments that scan `targets` with the rule file at `rulePath`. */
export function scanArgs(rulePath: string, targets: readonly string[]): string[] {
  return ["scan", "--config", rulePath, ...SCAN_FLAGS, ...targets];
}

export type SemgrepResult = {
  path: string;
  checkId: string;
  startLine: number;
  startCol: number;
  startOffset: number;
  endOffset: number;
};

export type SemgrepOutput = {
  version: string | null;
  results: SemgrepResult[];
  /** One summary line per entry of `errors[]`. */
  errors: string[];
  scanned: string[];
};

export type ParseOutcome = { ok: true; output: SemgrepOutput } | { ok: false; problem: string };

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Semgrep reports targets as given; `./src/a.cs` and `src/a.cs` name the same file. */
export function normalizeReportedPath(path: string): string {
  let current = path;
  while (current.startsWith("./")) current = current.slice(2);
  return current;
}

function offsetOf(position: Json): number | null {
  const offset = position["offset"] ?? 0;
  return typeof offset === "number" && Number.isInteger(offset) && offset >= 0 ? offset : null;
}

function oneBased(position: Json, key: "line" | "col"): number | null {
  const value = position[key];
  return typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : null;
}

function parsePositions(
  start: unknown,
  end: unknown,
): Omit<SemgrepResult, "path" | "checkId"> | null {
  if (!isObject(start) || !isObject(end)) return null;
  const startLine = oneBased(start, "line");
  const startCol = oneBased(start, "col");
  const [startOffset, endOffset] = [offsetOf(start), offsetOf(end)];
  if (startLine === null || startCol === null) return null;
  if (startOffset === null || endOffset === null) return null;
  return { startLine, startCol, startOffset, endOffset };
}

function parseResult(raw: unknown): SemgrepResult | null {
  if (!isObject(raw)) return null;
  const { path, check_id: checkId } = raw;
  if (typeof path !== "string" || typeof checkId !== "string") return null;
  const positions = parsePositions(raw["start"], raw["end"]);
  if (positions === null) return null;
  return { path: normalizeReportedPath(path), checkId, ...positions };
}

function errorType(type: unknown): string {
  if (typeof type === "string") return type;
  if (Array.isArray(type) && typeof type[0] === "string") return type[0];
  return "unknown error type";
}

function errorLine(raw: unknown): string {
  if (!isObject(raw)) return `unreadable error entry ${JSON.stringify(raw)}`;
  const level = typeof raw["level"] === "string" ? raw["level"] : "error";
  const where = typeof raw["path"] === "string" ? ` in ${raw["path"]}` : "";
  const message = typeof raw["message"] === "string" ? `: ${raw["message"]}` : "";
  return `${level} ${errorType(raw["type"])}${where}${message}`;
}

function parseScanned(paths: unknown): string[] | null {
  if (!isObject(paths) || !Array.isArray(paths["scanned"])) return null;
  const scanned = paths["scanned"];
  if (!scanned.every((p): p is string => typeof p === "string")) return null;
  return scanned.map(normalizeReportedPath);
}

function parseJson(stdout: string): unknown {
  try {
    return JSON.parse(stdout);
  } catch {
    return undefined;
  }
}

/**
 * Parses `semgrep scan --json` output.
 *
 * Args:
 *   stdout: The process's standard output, treated as untrusted text.
 *
 * Returns:
 *   The results, error summaries and scanned paths, or a problem naming what is missing.
 *   `extra.lines` is never read: logged-out Semgrep (1.100.0 and later) replaces it with
 *   "requires login", so the matched expression is taken from the byte offsets instead.
 */
export function parseSemgrepJson(stdout: string): ParseOutcome {
  const doc = parseJson(stdout);
  if (!isObject(doc)) {
    return { ok: false, problem: "semgrep output is not a JSON object" };
  }
  const { results, errors } = doc;
  const scanned = parseScanned(doc["paths"]);
  if (!Array.isArray(results) || !Array.isArray(errors) || scanned === null) {
    return { ok: false, problem: "semgrep JSON lacks results[], errors[] or paths.scanned" };
  }
  const parsed = results.map(parseResult);
  const bad = parsed.findIndex((r) => r === null);
  if (bad !== -1) {
    return {
      ok: false,
      problem: `semgrep result ${bad + 1} lacks path, check_id, start line and col, or offsets`,
    };
  }
  return {
    ok: true,
    output: {
      version: typeof doc["version"] === "string" ? doc["version"] : null,
      results: parsed.filter((r): r is SemgrepResult => r !== null),
      errors: errors.map(errorLine),
      scanned,
    },
  };
}
