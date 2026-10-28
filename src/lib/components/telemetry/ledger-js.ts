/**
 * The Node program inside the ledger writer. It is constant text: the ledger path and guard
 * directories arrive as argv, the extra redaction patterns as JSON in `HARNESS_PATTERNS`, and
 * the hook payload on stdin, so no value is ever spliced into code. It writes nothing to
 * stdout (a SessionStart hook's stdout would enter the agent's context) and never exits
 * non-zero: every problem is one stderr line and no ledger line.
 *
 * Redaction runs on each string before it is cut, then the cut is applied, so a secret
 * straddling a cut is masked whole. Rules, in order: values of the environment variables
 * named in `HARNESS_REDACT_ENV` (four characters or more), `Authorization:` and `Cookie:`
 * header values, `Bearer <token>`, `password=` values, then the configured patterns.
 */
export const LEDGER_JS = String.raw`
"use strict";
const fs = require("node:fs");
const path = require("node:path");

const MASK = "[redacted]";
const MAX_INPUT = 20000;
const MIN_ENV_VALUE = 4;
const KEPT_INPUT_FIELDS = ["command", "file_path", "url"];
const RULES = [
  [/((?:proxy-)?authorization["']?\s*:\s*["']?)[^\r\n"']+/gi, "$1" + MASK],
  [/((?:set-)?cookie["']?\s*:\s*["']?)[^\r\n"']+/gi, "$1" + MASK],
  [/\b(bearer\s+)[A-Za-z0-9._~+\/=-]+/gi, "$1" + MASK],
  [/\b(passw(?:or)?d["']?\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s"'&;,]+)/gi, "$1" + MASK],
];

function secretValues() {
  const names = (process.env.HARNESS_REDACT_ENV || "").split(",");
  const values = [];
  for (const name of names) {
    const value = process.env[name.trim()];
    if (value && value.length >= MIN_ENV_VALUE) values.push(value);
  }
  return values.sort((a, b) => b.length - a.length);
}

function loadRedaction() {
  const patterns = JSON.parse(process.env.HARNESS_PATTERNS || "[]");
  return { secrets: secretValues(), custom: patterns.map((p) => new RegExp(p, "g")) };
}

function redact(text, redaction) {
  let out = text;
  for (const secret of redaction.secrets) out = out.split(secret).join(MASK);
  for (const [rule, replacement] of RULES) out = out.replace(rule, replacement);
  for (const rule of redaction.custom) out = out.replace(rule, MASK);
  return out;
}

function bounded(value, limit, redaction) {
  if (typeof value !== "string") return undefined;
  return redact(value.slice(0, MAX_INPUT), redaction).slice(0, limit);
}

function keptInput(input, redaction) {
  if (input === null || typeof input !== "object") return undefined;
  const kept = {};
  for (const field of KEPT_INPUT_FIELDS) {
    const value = bounded(input[field], 500, redaction);
    if (value !== undefined) kept[field] = value;
  }
  return Object.keys(kept).length === 0 ? undefined : kept;
}

function responseText(response) {
  if (typeof response === "string") return response;
  if (response === null || typeof response !== "object") return undefined;
  if (typeof response.stdout === "string" && response.stdout !== "") return response.stdout;
  if (typeof response.content === "string") return response.content;
  if (!Array.isArray(response.content)) return undefined;
  return response.content.map((part) => (part && typeof part.text === "string" ? part.text : "")).join("");
}

function buildLine(payload, redaction) {
  const field = (value, limit) => bounded(value, limit, redaction);
  const event = field(payload.hook_event_name, 100) || "unknown";
  const line = { ts: new Date().toISOString(), event };
  if (event === "Decision") {
    line.what = field(payload.what, 500);
    line.why = field(payload.why, 500);
    return line;
  }
  line.session_id = field(payload.session_id, 200);
  line.cwd = field(payload.cwd, 500);
  line.tool_name = field(payload.tool_name, 200);
  line.tool_use_id = field(payload.tool_use_id, 200);
  line.tool_input = keptInput(payload.tool_input, redaction);
  line.tool_response_excerpt = field(responseText(payload.tool_response), 300);
  if (typeof payload.duration_ms === "number") line.duration_ms = payload.duration_ms;
  if (event === "UserPromptSubmit") line.prompt_excerpt = field(payload.prompt, 200);
  return line;
}

function readPayload() {
  let payload;
  try {
    payload = JSON.parse(fs.readFileSync(0, "utf8"));
  } catch (error) {
    throw new Error("stdin is not a JSON hook payload (" + error.message + "); no line written");
  }
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("stdin JSON is not an object; no line written");
  }
  return payload;
}

function refuseSymlinks(directories) {
  for (const directory of directories) {
    let stats;
    try {
      stats = fs.lstatSync(directory);
    } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    if (stats.isSymbolicLink()) throw new Error("refusing to write through symlink " + directory);
  }
}

function append(ledger, directories, text) {
  refuseSymlinks(directories);
  fs.mkdirSync(path.dirname(ledger), { recursive: true });
  const c = fs.constants;
  let fd;
  try {
    fd = fs.openSync(ledger, c.O_WRONLY | c.O_APPEND | c.O_CREAT | c.O_NOFOLLOW, 0o600);
  } catch (error) {
    if (error.code === "ELOOP") throw new Error("refusing to write through symlink " + ledger);
    throw error;
  }
  try {
    fs.writeSync(fd, text);
  } finally {
    fs.closeSync(fd);
  }
}

function main() {
  const [ledger, ...directories] = process.argv.slice(1);
  const redaction = loadRedaction();
  const line = buildLine(readPayload(), redaction);
  append(ledger, directories, JSON.stringify(line) + "\n");
}

try {
  main();
} catch (error) {
  process.stderr.write("telemetry: " + error.message + "\n");
}
`;
