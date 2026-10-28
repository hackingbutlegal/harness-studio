/**
 * The generated deny hook. The logic is constant text; every value it acts on (hosts, paths,
 * phrases, patterns) is read at run time from `scripts/hooks/roe-rules.json`, so config
 * values never become code. Any internal failure exits 2: the hook fails closed.
 */
import { RULES_PATH, SCRIPT_PATH } from "@/lib/components/security-boundaries/settings";

/** The node program the script runs with `node -e`; the rules file path is its first argument. */
export const ENFORCER_PROGRAM = String.raw`"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const MAX_DEPTH = 6;
const BACKTICK = "\x60";
const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit"]);
const NETWORK_COMMANDS = new Set([
  "curl", "wget", "nc", "ncat", "ssh", "scp", "git", "pip", "pip3", "npm", "pnpm", "yarn",
]);
const GIT_NETWORK = new Set(["clone", "fetch", "pull", "push"]);
const PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn"]);
const PACKAGE_INSTALL = new Set(["add", "install", "i"]);
const BARE_HOST_COMMANDS = new Set(["curl", "wget", "nc", "ncat", "ssh", "scp"]);
const FIRST_POSITIONAL_ONLY = new Set(["ssh", "nc", "ncat"]);
const VALUE_FLAGS = new Set([
  "-o", "-O", "-d", "-H", "-X", "-A", "-u", "-e", "-b", "-c", "-T", "-m", "-F", "-p", "-i",
  "-l", "-w", "--output", "--output-document", "--header", "--data", "--request", "--user",
  "--user-agent", "--max-time", "--connect-timeout", "--retry", "--post-data", "--cookie",
  "--referer", "--upload-file", "--form",
]);
const GIT_VALUE_OPTIONS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace"]);
const DEFAULT_PORTS = { "http:": 80, "https:": 443, "ssh:": 22, "git:": 9418, "ftp:": 21 };
const HOST_SHAPE =
  /^(?:\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*)$/;
const USER_AT_HOST = /^[^\s@\/:=]+@(\[[^\]]+\]|[^\s@\/:]+)(?::.*)?$/;
const URL_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//;

class Denial extends Error {
  constructor(id, reason) {
    super(reason);
    this.id = id;
  }
}

function fail(message) {
  throw new Error(message);
}

function requireString(value, what) {
  if (typeof value !== "string" || value === "") fail(what + " is missing or not a string");
  return value;
}

function tokenize(text) {
  const segments = [];
  let tokens = [];
  let current = "";
  let started = false;
  let quote = null;
  const endToken = () => {
    if (started) tokens.push(current);
    current = "";
    started = false;
  };
  const endSegment = () => {
    endToken();
    if (tokens.length > 0) segments.push(tokens);
    tokens = [];
  };
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quote !== null) {
      if (c === quote) quote = null;
      else if (c === "\\" && quote === '"' && i + 1 < text.length) current += text[++i];
      else current += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      started = true;
    } else if (c === "\\" && i + 1 < text.length) {
      current += text[++i];
      started = true;
    } else if (c === " " || c === "\t") {
      endToken();
    } else if (";&|\n()".includes(c) || c === BACKTICK) {
      endSegment();
    } else if (c === ">") {
      endToken();
      const double = text[i + 1] === ">";
      tokens.push(double ? ">>" : ">");
      if (double) i += 1;
    } else {
      current += c;
      started = true;
    }
  }
  endSegment();
  return segments;
}

function isNested(token, previous) {
  const shellFlag = previous !== undefined && (/^-[A-Za-z]*c$/.test(previous) || previous === "eval");
  return shellFlag || token.includes("$(") || token.includes(BACKTICK);
}

function segmentsOf(text, depth) {
  if (depth > MAX_DEPTH) fail("command nests deeper than " + MAX_DEPTH + " levels; cannot inspect it");
  const out = [];
  for (const segment of tokenize(text)) {
    out.push(segment);
    segment.forEach((token, index) => {
      if (isNested(token, segment[index - 1])) out.push(...segmentsOf(token, depth + 1));
    });
  }
  return out;
}

function canon(target) {
  const absolute = path.resolve(target);
  const tail = [];
  let head = absolute;
  for (;;) {
    try {
      return path.join(fs.realpathSync(head), ...tail.reverse());
    } catch {
      const parent = path.dirname(head);
      if (parent === head) return absolute;
      tail.push(path.basename(head));
      head = parent;
    }
  }
}

function under(child, parent) {
  const prefix = parent.endsWith(path.sep) ? parent : parent + path.sep;
  return child === parent || child.startsWith(prefix);
}

function expandHome(value) {
  const home = os.homedir();
  if (value === "~" || value === "$HOME" || value === "\${HOME}") return home;
  for (const lead of ["~/", "$HOME/", "\${HOME}/"]) {
    if (value.startsWith(lead)) return path.join(home, value.slice(lead.length));
  }
  return value;
}

function hostMatches(entry, host, port) {
  const exact = entry.host === host;
  const wild = entry.host.startsWith("*.") && host.endsWith(entry.host.slice(1));
  return (exact || wild) && (entry.port === null || entry.port === port);
}

function parseEntry(text) {
  const match = /^(.*?)(?::(\d{1,5}))?$/.exec(text.toLowerCase());
  return { host: match[1].replace(/\.$/, ""), port: match[2] === undefined ? null : Number(match[2]) };
}

function assertAllowed(rule, target) {
  const host = target.host.toLowerCase().replace(/\.$/, "");
  const entries = rule.inScopeHosts.map(parseEntry);
  if (entries.some((entry) => hostMatches(entry, host, target.port))) return;
  const shown = target.port === null ? host : host + ":" + target.port;
  const scope = rule.inScopeHosts.length === 0 ? "none" : rule.inScopeHosts.join(", ");
  throw new Denial(rule.id, "host " + shown + " is not in scope.inScopeHosts (" + scope + ")");
}

function urlTarget(text, fallbackPort) {
  let url;
  try {
    url = new URL(text);
  } catch {
    fail("cannot parse the URL " + text + "; fix it or stop");
  }
  const protocol = url.protocol.replace(/^git\+/, "");
  const port = url.port === "" ? (DEFAULT_PORTS[protocol] ?? fallbackPort) : Number(url.port);
  return { host: url.hostname, port };
}

function looksLikeHost(host) {
  if (host === "localhost" || /^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return true;
  return /\.[A-Za-z][A-Za-z-]*$/.test(host) && HOST_SHAPE.test(host);
}

function bareTarget(arg, needRemoteSpec) {
  const match = /^(\[[^\]]+\]|[^:\/]+)(?::([^\/]*))?(?:\/.*)?$/.exec(arg);
  if (match === null || !looksLikeHost(match[1])) return null;
  if (needRemoteSpec && match[2] === undefined) return null;
  const port = match[2] !== undefined && /^\d+$/.test(match[2]) ? Number(match[2]) : null;
  return { host: match[1], port };
}

function positionals(args) {
  const out = [];
  let skip = false;
  for (const arg of args) {
    if (skip) skip = false;
    else if (arg.startsWith("-")) skip = VALUE_FLAGS.has(arg);
    else out.push(arg);
  }
  return out;
}

function urlsIn(args) {
  const found = [];
  for (const arg of args) {
    const equals = arg.indexOf("=");
    for (const candidate of equals === -1 ? [arg] : [arg, arg.slice(equals + 1)]) {
      if (URL_SCHEME.test(candidate)) found.push(urlTarget(candidate, null));
    }
  }
  return found;
}

function isNetworkUse(command, args) {
  if (command === "git") return args.some((arg) => GIT_NETWORK.has(arg));
  if (PACKAGE_MANAGERS.has(command)) return args.some((arg) => PACKAGE_INSTALL.has(arg));
  return true;
}

function plainTargets(command, args) {
  const found = [];
  const bare = [];
  const operands = positionals(args);
  for (const arg of operands) {
    const userHost = USER_AT_HOST.exec(arg);
    if (userHost !== null) found.push({ host: userHost[1], port: 22 });
    else if (!URL_SCHEME.test(arg)) bare.push(arg);
  }
  if (!BARE_HOST_COMMANDS.has(command)) return found;
  const candidates = FIRST_POSITIONAL_ONLY.has(command) ? bare.slice(0, 1) : bare;
  for (const arg of candidates) {
    const target = bareTarget(arg, command === "scp");
    if (target !== null) found.push(target);
  }
  return found;
}

function targetsOf(segment) {
  const at = segment.findIndex((token) => NETWORK_COMMANDS.has(path.basename(token)));
  if (at === -1) return [];
  const command = path.basename(segment[at]);
  const args = segment.slice(at + 1);
  if (!isNetworkUse(command, args)) return [];
  return [...urlsIn(args), ...plainTargets(command, args)];
}

function commandOf(input) {
  return requireString(input.command, "tool_input.command");
}

function checkEgress(rule, tool, input) {
  if (tool === "WebFetch") {
    assertAllowed(rule, urlTarget(requireString(input.url, "tool_input.url"), null));
    return;
  }
  if (tool !== "Bash") return;
  for (const segment of segmentsOf(commandOf(input), 0)) {
    for (const target of targetsOf(segment)) assertAllowed(rule, target);
  }
}

function gitSubcommand(segment) {
  const at = segment.findIndex((token) => path.basename(token) === "git");
  if (at === -1) return null;
  for (let i = at + 1; i < segment.length; i += 1) {
    const token = segment[i];
    if (GIT_VALUE_OPTIONS.has(token)) i += 1;
    else if (!token.startsWith("-")) return { name: token, args: segment.slice(i + 1) };
  }
  return null;
}

function checkAttribution(rule, tool, input) {
  if (tool !== "Bash") return;
  const command = commandOf(input);
  const commits = segmentsOf(command, 0)
    .map(gitSubcommand)
    .filter((sub) => sub !== null && sub.name === "commit");
  if (commits.length === 0) return;
  const lowered = command.toLowerCase();
  const phrase = rule.phrases.find((candidate) => lowered.includes(candidate.toLowerCase()));
  if (phrase !== undefined) {
    throw new Denial(rule.id, "git commit text contains AI attribution (" + phrase + "); remove it and commit again");
  }
  const fromFile = (arg) => arg === "--file" || arg.startsWith("--file=") || /^-[A-Za-z]*F/.test(arg);
  if (commits.some((sub) => sub.args.some(fromFile))) {
    throw new Denial(rule.id, "git commit reads its message from a file (-F/--file), which this hook cannot inspect; pass the message with -m");
  }
}

function pathTargets(token, base) {
  const equals = token.indexOf("=");
  const out = [];
  for (const candidate of equals === -1 ? [token] : [token, token.slice(equals + 1)]) {
    if (candidate.includes("$(") || candidate.includes(BACKTICK)) continue;
    const expanded = expandHome(candidate);
    if (expanded.startsWith("$")) continue;
    const glob = expanded.search(/[*?[]/);
    const literal = glob === -1 ? expanded : expanded.slice(0, expanded.lastIndexOf("/", glob) + 1);
    if (literal === "") continue;
    out.push(canon(path.resolve(base, literal)));
  }
  return out;
}

function writeTargets(segment) {
  const targets = [];
  segment.forEach((token, index) => {
    const next = segment[index + 1];
    if ((token === ">" || token === ">>") && next !== undefined) targets.push([next, false]);
  });
  const at = segment.findIndex((token) => ["tee", "sed", "cp", "mv", "rm"].includes(path.basename(token)));
  if (at === -1) return targets;
  const name = path.basename(segment[at]);
  const args = segment.slice(at + 1);
  const operands = args.filter((arg) => !arg.startsWith("-"));
  const inPlace = args.some((arg) => /^-[A-Za-z]*i/.test(arg) || arg.startsWith("--in-place"));
  if (name === "tee" || (name === "sed" && inPlace)) targets.push(...operands.map((o) => [o, false]));
  if (name === "cp" && operands.length > 0) targets.push([operands[operands.length - 1], false]);
  if (name === "mv" || name === "rm") targets.push(...operands.map((o) => [o, true]));
  return targets;
}

function protectedHit(entries, target, destructive) {
  return entries.some((entry) => under(target, entry) || (destructive && under(entry, target)));
}

function checkProtected(rule, tool, input, env) {
  const entries = rule.paths.map((entry) => canon(path.resolve(env.root, expandHome(entry))));
  const reason = (shown) => shown + " is protected (hooks file, settings or hook scripts); the agent may not modify it";
  if (WRITE_TOOLS.has(tool)) {
    const shown = requireString(input.file_path, "tool_input.file_path");
    const target = canon(path.resolve(env.base, expandHome(shown)));
    if (protectedHit(entries, target, false)) throw new Denial(rule.id, reason(shown));
    return;
  }
  if (tool !== "Bash") return;
  for (const segment of segmentsOf(commandOf(input), 0)) {
    for (const [shown, destructive] of writeTargets(segment)) {
      const targets = pathTargets(shown, env.base);
      if (targets.some((target) => protectedHit(entries, target, destructive))) {
        throw new Denial(rule.id, reason(shown));
      }
    }
  }
}

function scopeRoots(rule, env) {
  const repoRoot = requireString(rule.repoRoot, "repoRoot of rule " + rule.id);
  if (!Array.isArray(rule.studioWritable)) fail("studioWritable of rule " + rule.id + " is not a list");
  const roots = [];
  for (const entry of rule.inScopePaths) {
    roots.push(canon(path.resolve(env.root, entry)), canon(path.resolve(repoRoot, entry)));
  }
  for (const entry of rule.studioWritable) roots.push(canon(path.resolve(env.root, entry)));
  return roots;
}

function checkScope(rule, tool, input, env) {
  if (!WRITE_TOOLS.has(tool)) return;
  const shown = requireString(input.file_path, "tool_input.file_path");
  const target = canon(path.resolve(env.base, expandHome(shown)));
  if (target.split(path.sep).includes(".git")) {
    throw new Denial(rule.id, "write to " + shown + " is refused: nothing under .git may be written");
  }
  if (scopeRoots(rule, env).some((root) => under(target, root))) return;
  throw new Denial(rule.id, "write to " + shown + " is outside scope.inScopePaths (" + rule.inScopePaths.join(", ") + ")");
}

function checkPattern(rule, tool, input) {
  if (tool !== "Bash") return;
  if (new RegExp(rule.pattern, "i").test(commandOf(input))) {
    throw new Denial(rule.id, "the command matches this rule's deny pattern: " + rule.text);
  }
}

const CHECKS = {
  "ai-attribution": checkAttribution,
  egress: checkEgress,
  "protected-paths": checkProtected,
  "scope-paths": checkScope,
  "deny-pattern": checkPattern,
};

function readJson(source, what) {
  try {
    return JSON.parse(fs.readFileSync(source, "utf8"));
  } catch (error) {
    return fail("cannot read " + what + ": " + error.message);
  }
}

function main() {
  const rules = readJson(process.argv[1], "the rules file " + process.argv[1]);
  if (rules.version !== 1 || !Array.isArray(rules.rules)) fail("the rules file is not version 1");
  const payload = readJson(0, "the hook payload on stdin");
  const tool = requireString(payload.tool_name, "tool_name");
  const input = payload.tool_input ?? {};
  const root = canon(process.cwd());
  const env = { root, base: typeof payload.cwd === "string" ? payload.cwd : root };
  for (const rule of rules.rules) {
    const check = CHECKS[rule.kind] ?? fail("unknown rule kind " + rule.kind + " for " + rule.id);
    check(rule, tool, input, env);
  }
}

try {
  main();
} catch (error) {
  const message = error instanceof Denial
    ? "denied by rules of engagement: " + error.id + ": " + error.message
    : "roe hook error: " + (error instanceof Error ? error.message : String(error));
  fs.writeSync(2, message + "\n");
  process.exit(2);
}
`;

/**
 * The bash script for the deny hook: a constant wrapper around the constant node program.
 *
 * Returns:
 *   Text that starts with `set -euo pipefail`, runs the program over the rules file next to
 *   it, and exits 2 for a denial and for every internal failure, node missing included.
 */
export function denyScript(): string {
  return [
    "#!/usr/bin/env bash",
    "set -euo pipefail",
    `# ${SCRIPT_PATH}: the Security Boundaries deny hook; rules come from ${RULES_PATH}.`,
    "# Fails closed: exit 2 blocks the tool call, for a denial and for any internal error.",
    "",
    'case "$0" in',
    '  */*) HERE="${0%/*}" ;;',
    '  *) HERE="." ;;',
    "esac",
    'RULES="$HERE/roe-rules.json"',
    "",
    "if ! command -v node >/dev/null 2>&1; then",
    '  echo "roe hook error: node is not on PATH" >&2',
    "  exit 2",
    "fi",
    "",
    "IFS= read -r -d '' PROGRAM <<'ROE_PROGRAM' || true",
    ENFORCER_PROGRAM.trimEnd(),
    "ROE_PROGRAM",
    "",
    "status=0",
    'node -e "$PROGRAM" "$RULES" || status=$?',
    'if [ "$status" -eq 0 ]; then',
    "  exit 0",
    "fi",
    'if [ "$status" -ne 2 ]; then',
    '  echo "roe hook error: the enforcer exited with status $status" >&2',
    "fi",
    "exit 2",
    "",
  ].join("\n");
}
