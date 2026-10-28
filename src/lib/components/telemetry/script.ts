import { LEDGER_JS } from "@/lib/components/telemetry/ledger-js";
import type { Settings } from "@/lib/components/telemetry/settings";
import { generatedMarker } from "@/lib/generation/header";

/** Repo-relative paths of the two generated scripts and the files they write. */
export const LEDGER_SCRIPT = "scripts/hooks/ledger-append.sh";
export const DECISION_SCRIPT = "scripts/decision.sh";
export const LEDGER_PATH = ".work/telemetry/ledger.jsonl";
export const SCHEMA_PATH = ".work/telemetry/schema.md";
/** The command every generated hook runs; Claude Code runs hooks with the studio folder as cwd. */
export const HOOK_COMMAND = `bash ${LEDGER_SCRIPT}`;

/**
 * Renders the ledger writer. `ledger-append.sh [ledger]` reads one hook payload on stdin and
 * appends one redacted line to the ledger (default: `.work/telemetry/ledger.jsonl` under the
 * folder that holds `scripts/`, the studio folder). It prints nothing to stdout and always
 * exits 0.
 *
 * Args:
 *   settings: Supplies the extra redaction patterns, embedded as a JSON array of data.
 */
export function ledgerAppendScript(settings: Settings): string {
  const patterns = JSON.stringify(settings.redactPatterns);
  return [
    "#!/usr/bin/env bash",
    "# Observation never blocks the agent: every path exits 0. See .work/telemetry/schema.md.",
    "set -euo pipefail",
    "",
    "IFS= read -r -d '' REDACT_PATTERNS <<'HARNESS_PATTERNS' || true",
    patterns,
    "HARNESS_PATTERNS",
    "",
    "IFS= read -r -d '' LEDGER_JS <<'HARNESS_JS' || true",
    LEDGER_JS.trim(),
    "HARNESS_JS",
    "",
    "append_line() {",
    "  local root ledger",
    "  # The ledger lives under .work/ beside scripts/ (the studio folder), never in the repo.",
    '  root="$(cd "$(dirname "$0")/../.." && pwd)" || return 1',
    '  if [ "$#" -ge 1 ] && [ -n "$1" ]; then',
    '    ledger="$1"',
    '    HARNESS_PATTERNS="$REDACT_PATTERNS" node -e "$LEDGER_JS" -- "$ledger" "$(dirname "$ledger")"',
    "  else",
    '    ledger="$root/.work/telemetry/ledger.jsonl"',
    '    HARNESS_PATTERNS="$REDACT_PATTERNS" node -e "$LEDGER_JS" -- "$ledger" \\',
    '      "$root/.work" "$root/.work/telemetry"',
    "  fi",
    "}",
    "",
    'if ! append_line "$@"; then',
    '  echo "telemetry: could not run the ledger writer (is node on PATH?); no line written" >&2',
    "fi",
    "exit 0",
    "",
  ].join("\n");
}

/**
 * Renders `decision.sh "<what>" "<why>"`, which hands a Decision line to the ledger writer so
 * it gets the same redaction. Misuse exits 2 with usage; a ledger problem is reported on
 * stderr by the writer and does not fail the command.
 */
export function decisionScript(): string {
  return [
    "#!/usr/bin/env bash",
    generatedMarker("telemetry"),
    "set -euo pipefail",
    "",
    'if [ "$#" -ne 2 ] || [ -z "$1" ] || [ -z "$2" ]; then',
    '  echo "usage: bash scripts/decision.sh \\"<what you chose>\\" \\"<why>\\"" >&2',
    "  exit 2",
    "fi",
    "",
    "payload=$(node -e '",
    "  const [what, why] = process.argv.slice(1);",
    '  process.stdout.write(JSON.stringify({ hook_event_name: "Decision", what, why }));',
    '\' -- "$1" "$2")',
    "",
    'printf \'%s\' "$payload" | bash "$(dirname "$0")/hooks/ledger-append.sh"',
    "",
  ].join("\n");
}
