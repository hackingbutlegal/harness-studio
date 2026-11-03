import type { ProbeResult } from "@/lib/adapters/types";
import type { ReadinessProbe, TargetConfig } from "@/lib/config/target-config";
import { TIMEOUT_CODE, type Runner } from "@/lib/evidence/git";

const COMMAND_TIMEOUT_MS = 30_000;
const CURL_MAX_TIME_SECONDS = "15";
const MAX_OUTPUT_CHARS = 4000;
const TAIL_CHARS = 1000;
const CUT_MARKER = "\n[… output cut …]\n";
const ASCII_WHITESPACE = new Set([" ", "\t", "\r", "\n"]);
const ALLOWED_URL_PREFIXES = ["http://", "https://"];
const STATUS_WRITE_OUT = "\n%{http_code}";
const HTTP_STATUS = /^\d{3}$/;

type UrlRun = Extract<ReadinessProbe["run"], { url: string }>;
type Outcome = { ok: boolean; output: string };

interface TokenizerState {
  tokens: string[];
  current: string;
  inToken: boolean;
  quote: string | null;
}

function step(state: TokenizerState, char: string): void {
  if (state.quote !== null) {
    if (char === state.quote) {
      state.quote = null;
    } else {
      state.current += char;
    }
  } else if (char === "'" || char === '"') {
    state.quote = char;
    state.inToken = true;
  } else if (ASCII_WHITESPACE.has(char)) {
    if (state.inToken) {
      state.tokens.push(state.current);
    }
    state.current = "";
    state.inToken = false;
  } else {
    state.current += char;
    state.inToken = true;
  }
}

/**
 * Splits a command string into argv without a shell.
 *
 * ASCII whitespace (space, tab, CR, LF) separates tokens; single or double
 * quotes group characters literally. Backslashes are literal (no escapes), and
 * there is no `$` expansion or globbing.
 *
 * Args:
 *   command: The command line from a readiness probe.
 *
 * Returns:
 *   The argv, program first.
 *
 * Throws:
 *   Error on an unterminated quote or an empty command.
 */
export function tokenizeCommand(command: string): string[] {
  const state: TokenizerState = { tokens: [], current: "", inToken: false, quote: null };
  for (const char of command) {
    step(state, char);
  }
  if (state.quote !== null) {
    throw new Error(`unterminated ${state.quote} quote in command: ${command}`);
  }
  if (state.inToken) {
    state.tokens.push(state.current);
  }
  if (state.tokens.length === 0) {
    throw new Error("empty command");
  }
  return state.tokens;
}

/**
 * Caps output at `MAX_OUTPUT_CHARS`, keeping the head and the tail: a failing command
 * says why at the end, and so does the runner's own note when it killed the command.
 */
export function truncate(text: string): string {
  return keepEnds(text, MAX_OUTPUT_CHARS, TAIL_CHARS);
}

/** `text` when it fits in `max`; otherwise `max` chars: the head, a cut marker and `tail` chars. */
export function keepEnds(text: string, max: number, tail: number): string {
  if (text.length <= max) return text;
  const head = max - tail - CUT_MARKER.length;
  return `${text.slice(0, head)}${CUT_MARKER}${text.slice(-tail)}`;
}

function lookupPath(value: unknown, dottedPath: string): unknown {
  let current = value;
  for (const key of dottedPath.split(".")) {
    if (current === null || typeof current !== "object" || !Object.hasOwn(current, key)) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

function identityMatches(body: string, field: string, expected: string): boolean {
  try {
    return lookupPath(JSON.parse(body), field) === expected;
  } catch {
    return false;
  }
}

async function commandProbe(
  cfg: TargetConfig,
  command: string,
  run: Runner,
): Promise<{ ok: boolean; output: string }> {
  const [program = "", ...args] = tokenizeCommand(command);
  const result = await run(program, args, { cwd: cfg.repoPath, timeoutMs: COMMAND_TIMEOUT_MS });
  const output = `${result.stdout}${result.stderr}`.trim();
  const timedOut = result.code === TIMEOUT_CODE;
  return { ok: result.code === 0, output: truncate(output), ...(timedOut ? { timedOut } : {}) };
}

/**
 * Builds curl's argv. Without `expectStatus`, `-f` makes any non-2xx a failure; with it,
 * `-f` is dropped and `-w` appends the status on a line of its own after the body.
 * `--data-raw` sends the body verbatim (a leading `@` is not a file reference).
 * `-k` skips certificate verification, only when `insecureTls` is true.
 */
function curlArgs(probe: UrlRun): string[] {
  const withStatus = probe.expectStatus !== undefined;
  const args = ["-sS", ...(probe.insecureTls === true ? ["-k"] : [])];
  if (!withStatus) args.push("-f");
  args.push("--max-time", CURL_MAX_TIME_SECONDS, "--proto", "=http,https");
  if (withStatus) args.push("-o", "-", "-w", STATUS_WRITE_OUT);
  if (probe.method === "POST") args.push("-X", "POST");
  if (probe.body !== undefined) args.push("--data-raw", probe.body);
  args.push("--", probe.url);
  return args;
}

/** Splits the status line `-w` appended off the body; `status` is undefined if absent. */
function splitStatus(stdout: string): { body: string; status: number | undefined } {
  const cut = stdout.lastIndexOf("\n");
  const tail = cut === -1 ? "" : stdout.slice(cut + 1).trim();
  if (!HTTP_STATUS.test(tail)) return { body: stdout, status: undefined };
  return { body: stdout.slice(0, cut), status: Number(tail) };
}

function statusOutcome(probe: UrlRun, stdout: string): Outcome {
  const { body, status } = splitStatus(stdout);
  if (status === undefined) {
    return { ok: false, output: truncate(`no HTTP status in curl output: ${stdout}`) };
  }
  const identity = identityMatches(body, probe.identityField, probe.identityEquals);
  return {
    ok: status === probe.expectStatus && identity,
    output: truncate(`HTTP ${status}: ${body}`),
  };
}

async function urlProbe(cfg: TargetConfig, probe: UrlRun, run: Runner): Promise<Outcome> {
  if (!ALLOWED_URL_PREFIXES.some((prefix) => probe.url.startsWith(prefix))) {
    const refused = `refused url ${JSON.stringify(probe.url)}`;
    return { ok: false, output: `${refused}: only http:// and https:// urls are allowed` };
  }
  const opts = { cwd: cfg.repoPath, timeoutMs: COMMAND_TIMEOUT_MS };
  const result = await run("curl", curlArgs(probe), opts);
  if (result.code !== 0) {
    return { ok: false, output: truncate(result.stderr.trim()) };
  }
  if (probe.expectStatus !== undefined) return statusOutcome(probe, result.stdout);
  const ok = identityMatches(result.stdout, probe.identityField, probe.identityEquals);
  return { ok, output: truncate(result.stdout) };
}

/**
 * Runs one readiness probe; any thrown error becomes a failed result.
 *
 * Args:
 *   cfg: The target configuration (its `repoPath` is the working directory).
 *   probe: The probe to run.
 *   run: The process runner.
 *
 * Returns:
 *   The probe's result; never rejects.
 */
export async function runProbe(
  cfg: TargetConfig,
  probe: ReadinessProbe,
  run: Runner,
): Promise<ProbeResult> {
  try {
    const outcome =
      "command" in probe.run
        ? await commandProbe(cfg, probe.run.command, run)
        : await urlProbe(cfg, probe.run, run);
    return { kind: probe.kind, ...outcome };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { kind: probe.kind, ok: false, output: `probe error: ${message}` };
  }
}

/**
 * Runs every configured readiness probe in order.
 *
 * Args:
 *   cfg: The target configuration whose `readiness` list is run.
 *   run: The process runner.
 *
 * Returns:
 *   One result per probe, in configuration order; a failing probe never aborts the list.
 */
export async function runProbes(cfg: TargetConfig, run: Runner): Promise<ProbeResult[]> {
  const results: ProbeResult[] = [];
  for (const probe of cfg.readiness) {
    results.push(await runProbe(cfg, probe, run));
  }
  return results;
}
