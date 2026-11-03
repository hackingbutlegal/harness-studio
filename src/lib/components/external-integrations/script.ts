import type { Auth } from "@/lib/components/external-integrations/config";
import {
  API_BASE,
  FETCH_FLAGS,
  GH_FLAGS,
  GH_NO_LOGIN_CODE,
  REMOTE_PREFIXES,
} from "@/lib/components/external-integrations/github";
import type { Settings } from "@/lib/components/external-integrations/settings";
import { shellQuote } from "@/lib/components/local-validation/scripts";
import { generatedMarker } from "@/lib/generation/header";
import { repoRootLine } from "@/lib/generation/repo-root";

/** Repo-relative path of the generated fetcher. */
export const SCRIPT_PATH = "scripts/gh-fact.sh";
const SCRIPT_DIR = ".work/integrations";
/** Where the script saves the raw response body and the record it prints. */
export const SCRIPT_RESPONSE = `${SCRIPT_DIR}/gh-fact.response.txt`;
export const SCRIPT_RECORD = `${SCRIPT_DIR}/gh-fact.md`;
const TEMP_FILE = `tmp=$(mktemp ${SCRIPT_DIR}/gh-fact.XXXXXX)`;

const LINE_TERMINATORS = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/g;
const SAFE_WORD = /^[A-Za-z0-9_.,:=%+/-]+$/;

/**
 * Reads a JSON body on stdin; argv is the slug then the required fields. Prints one record
 * line per field (`full_name` first) and a blocker line, and exits 0 only when `full_name`
 * equals the slug case-insensitively and every field is present; a `null` value counts as
 * missing, as in `assessResponse`. Constant text: config values reach it only as quoted argv.
 */
export const FACT_CHECK_SNIPPET = [
  "const [slug, ...fields] = process.argv.slice(1);",
  "let body;",
  'try { body = JSON.parse(require("node:fs").readFileSync(0, "utf8")); }',
  'catch { console.log("- blocker: the response is not JSON"); process.exit(1); }',
  "const lookup = (path) => {",
  "  let current = body;",
  '  for (const key of path.split(".")) {',
  '    if (current === null || typeof current !== "object" || !Object.hasOwn(current, key)) {',
  "      return undefined;",
  "    }",
  "    current = current[key];",
  "  }",
  "  return current === null ? undefined : current;",
  "};",
  "const missing = [];",
  'for (const field of ["full_name", ...fields]) {',
  "  const value = lookup(field);",
  "  if (value === undefined) missing.push(field);",
  '  const shown = value === undefined ? "(missing)" : JSON.stringify(value);',
  '  console.log("- " + field + ": " + shown);',
  "}",
  'const name = lookup("full_name");',
  'let blocker = "(none)";',
  'if (typeof name !== "string" || name.toLowerCase() !== slug.toLowerCase()) {',
  '  const seen = name === undefined ? "missing" : JSON.stringify(name);',
  '  blocker = "wrong identity: full_name is " + seen + ", not " + slug;',
  "} else if (missing.length > 0) {",
  '  blocker = "the response lacks required field(s): " + missing.join(", ");',
  "}",
  'console.log("- blocker: " + blocker);',
  'process.exit(blocker === "(none)" ? 0 : 1);',
]
  .map((line) => line.trim())
  .join(" ");

/** Replaces line breaks with spaces so a config value stays on one line. */
export function oneLine(value: string): string {
  return value.replace(LINE_TERMINATORS, " ");
}

function word(value: string): string {
  return SAFE_WORD.test(value) ? value : shellQuote(value);
}

function slugLines(slug: string | undefined): string[] {
  if (slug !== undefined) return [`slug=${shellQuote(slug)}`];
  const [ssh, https] = REMOTE_PREFIXES;
  const refusal =
    `gh-fact: origin is not ${ssh}<owner>/<repo> or ${https}<owner>/<repo> (optionally ` +
    "ending in .git); set slug in the studio config";
  return [
    "# No slug is configured: derive it from the repo's origin remote. Only github.com remotes",
    "# count; the remote URL is never printed, since it can carry credentials.",
    "remote=$(git -C \"$REPO_ROOT\" -c core.fsmonitor=false remote get-url origin) || remote=''",
    'case "$remote" in',
    `  ${ssh}*) slug=\${remote#${ssh}} ;;`,
    `  ${https}*) slug=\${remote#${https}} ;;`,
    "  *)",
    `    echo ${shellQuote(refusal)} >&2`,
    "    exit 2",
    "    ;;",
    "esac",
    "slug=${slug%.git}",
  ];
}

function slugCheckLines(): string[] {
  const refusal =
    "gh-fact: refusing the slug: expected <owner>/<repo> made of letters, digits, _ . or -, " +
    "with neither part . or ..";
  return [
    'case "$slug" in',
    "  ./* | ../* | */. | */..) slug='' ;;",
    "esac",
    "if ! [[ $slug =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]]; then",
    `  echo ${shellQuote(refusal)} >&2`,
    "  exit 2",
    "fi",
  ];
}

function guardLines(): string[] {
  const paths = [".work", SCRIPT_DIR, SCRIPT_RESPONSE, SCRIPT_RECORD].join(" ");
  return [
    "# A symlink committed to the repo could send these writes outside it: refuse any on the way.",
    `for path in ${paths}; do`,
    '  if [ -L "$path" ]; then',
    '    echo "gh-fact: refusing to write through the symlink $path; remove it and run again" >&2',
    "    exit 2",
    "  fi",
    "done",
    `mkdir -p ${SCRIPT_DIR}`,
    "# Each output is written to a temp file beside it, then moved into place; the trap removes",
    "# a temp file a failed write leaves behind.",
    "tmp=''",
    `trap '[ -z "$tmp" ] || rm -f -- "$tmp"' EXIT`,
  ];
}

function curlLines(): string[] {
  const curl = ["curl", ...FETCH_FLAGS.map(word), "--", '"$url"'].join(" ");
  return [
    `response=$(${curl}) || code=$?`,
    'if [ "$code" -ne 0 ]; then',
    '  echo "gh-fact: transport failure: curl exited $code with no HTTP response from $url" >&2',
    "  exit 1",
    "fi",
    "# curl appends the HTTP status on its own line; split it off the body.",
    `status=\${response##*$'\\n'}`,
    `body=\${response%$'\\n'*}`,
  ];
}

function ghLines(): string[] {
  const gh = ["gh", ...GH_FLAGS.map(word), '"repos/$slug"'].join(" ");
  return [
    "# gh exits non-zero on any non-2xx status too; the status line it includes decides.",
    `response=$(${gh}) || code=$?`,
    'case "$response" in',
    "  HTTP/*) ;;",
    "  *)",
    `    if [ "$code" -eq ${GH_NO_LOGIN_CODE} ]; then`,
    '      echo "gh-fact: gh has no login for github.com; run gh auth login" >&2',
    "      exit 2",
    "    fi",
    '    echo "gh-fact: transport failure: gh exited $code with no HTTP response from $url" >&2',
    "    exit 1",
    "    ;;",
    "esac",
    "# The first line is HTTP/<version> <status> <reason>; the body follows the blank line that",
    "# ends the headers.",
    `first=\${response%%$'\\n'*}`,
    `first=\${first%$'\\r'}`,
    "status=${first#* }",
    "status=${status%% *}",
    `body=\${response#*$'\\r\\n\\r\\n'}`,
  ];
}

function fetchLines(auth: Auth): string[] {
  return [
    `url="${API_BASE}$slug"`,
    "retrieved_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)",
    "code=0",
    ...(auth === "gh" ? ghLines() : curlLines()),
    TEMP_FILE,
    `printf '%s\\n' "$body" >"$tmp"`,
    `mv -f -- "$tmp" ${SCRIPT_RESPONSE}`,
  ];
}

function recordLines(requiredFields: string[]): string[] {
  const args = ['"$slug"', ...requiredFields.map(shellQuote)].join(" ");
  const check = `node -e ${shellQuote(FACT_CHECK_SNIPPET)} -- ${args}`;
  return [
    TEMP_FILE,
    "{",
    `  printf 'Question: %s\\n\\n' "$question"`,
    `  printf -- '- source_url: %s\\n' "$url"`,
    `  printf -- '- http_status: %s\\n' "$status"`,
    `  printf -- '- retrieved_at: %s\\n' "$retrieved_at"`,
    '} >"$tmp"',
    "result=0",
    "if [[ $status =~ ^2[0-9][0-9]$ ]]; then",
    "  # The identity and field check requires Node, which runs the studio on this machine.",
    `  printf '%s' "$body" | ${check} >>"$tmp" || result=$?`,
    "else",
    "  printf -- '- blocker: GitHub answered HTTP %s, not a success status\\n' \"$status\" \\",
    '    >>"$tmp"',
    "  result=1",
    "fi",
    `mv -f -- "$tmp" ${SCRIPT_RECORD}`,
    `cat ${SCRIPT_RECORD}`,
    'exit "$result"',
  ];
}

function headerLines(auth: Auth): string[] {
  if (auth === "gh") {
    return [
      "# Fetches one fact about this repo from the GitHub API through the gh CLI's own login.",
      "# Bounded: github.com only, one GET, no pagination; the token stays inside gh and is never",
      "# printed, copied or passed on.",
    ];
  }
  return [
    "# Fetches one public fact about this repo from the GitHub API. Bounded: https only, no",
    "# redirects, 15 s, 256 KiB, no retries, no ~/.curlrc, and never any credentials.",
  ];
}

/**
 * Builds `scripts/gh-fact.sh`, the bounded GitHub fact fetcher.
 *
 * It sends one GET for the repo record, with curl and `FETCH_FLAGS` (no credentials) or,
 * when `settings.auth` is `gh`, with `gh api` and `GH_FLAGS` through the gh CLI's login. It
 * saves the body to `SCRIPT_RESPONSE`, then prints the record (question first) and saves it
 * to `SCRIPT_RECORD`. It exits 0 only on HTTP 2xx, the right identity and every required
 * field. Before fetching it refuses (exit 2) when `.work`, `.work/integrations` or an output
 * path is a symlink, or when gh has no login; each output is written to a `mktemp` file
 * beside it and moved into place. It works in its own folder (the studio folder, where
 * `.work/` is) and reads the origin remote from the repo by absolute path.
 *
 * Args:
 *   repoPath: The absolute path of the target repo.
 *   settings: The component settings; every value is single-quoted as data.
 *
 * Returns:
 *   The script text, deterministic for the given settings.
 */
export function ghFactScript(repoPath: string, settings: Settings): string {
  const lines = [
    "#!/usr/bin/env bash",
    generatedMarker("external-integrations"),
    "set -euo pipefail",
    ...headerLines(settings.auth),
    "# .work/ sits beside this script's folder (the studio folder); only git reads the repo.",
    `cd "$(dirname "$0")/.."`,
    repoRootLine(repoPath),
    `question=${shellQuote(oneLine(settings.question))}`,
    ...slugLines(settings.slug),
    ...slugCheckLines(),
    ...guardLines(),
    ...fetchLines(settings.auth),
    ...recordLines(settings.requiredFields),
  ];
  return `${lines.join("\n")}\n`;
}
