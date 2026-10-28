import { LEDGER_PATH } from "@/lib/components/telemetry/script";
import type { Settings } from "@/lib/components/telemetry/settings";
import { oneLine } from "@/lib/evidence/record";

const HOOK_FIELDS: [string, string][] = [
  ["ts", "ISO 8601 time the line was written"],
  ["event", "the hook event name, for example `PostToolUse`"],
  ["session_id", "the Claude Code session"],
  ["cwd", "working directory of the session"],
  ["tool_name", "tool events only"],
  ["tool_use_id", "tool events only; joins Pre and Post lines and the RunSummary tool_calls"],
  [
    "tool_input",
    "tool events only; only `command`, `file_path` and `url` are kept, each cut to 500 characters",
  ],
  [
    "tool_response_excerpt",
    "PostToolUse only; the first 300 characters of stdout, else of content, when present",
  ],
  ["duration_ms", "PostToolUse only"],
  ["prompt_excerpt", "UserPromptSubmit only; the first 200 characters of the prompt"],
];

const SUMMARY_FIELDS =
  "run_id, purpose, task_type, started_at, ended_at, outcome, model_requested, models, " +
  "cost_usd, turns, session_id, tool_calls[] (tool_use_id, tool_name, model)";

function retentionSection(settings: Settings): string[] {
  const { retention } = settings;
  return [
    "## Retention decisions",
    "",
    `1. What is worth preserving? ${oneLine(retention.keep)}`,
    `2. At what level of detail? ${oneLine(retention.detail)}`,
    `3. How long does it remain valid? ${oneLine(retention.validFor)}`,
    `4. Who needs to know about it? ${oneLine(retention.audience)}`,
    `5. When should it enter the context window? ${oneLine(retention.entersContext)}`,
    `6. When, if ever, should it be revised? ${oneLine(retention.revised)}`,
  ];
}

function redactionSection(settings: Settings): string[] {
  const extra = settings.redactPatterns.length;
  return [
    "## Redaction",
    "",
    "Before a line is written, matches are replaced with `[redacted]`:",
    "",
    "- the value of `Authorization:` and `Cookie:` headers (also `Proxy-Authorization`, `Set-Cookie`)",
    "- the token after `Bearer`",
    "- the value after `password=` or `password:` (also `passwd`)",
    "- the value of every environment variable named in the comma list `HARNESS_REDACT_ENV`,",
    "  when the value is four characters or longer",
    `- ${extra} configured pattern${extra === 1 ? "" : "s"} (JavaScript, case-sensitive)`,
    "",
    "Redaction is pattern-based. A secret in another shape is not caught, so treat the ledger as",
    "sensitive regardless: do not share it, paste it into a prompt or commit it.",
  ];
}

/**
 * Builds `.work/telemetry/schema.md`: what each ledger line holds, the retention answers and
 * the redaction rules. Deterministic for the given settings.
 */
export function schemaDoc(settings: Settings): string {
  return [
    "# Telemetry ledger",
    "",
    `\`${LEDGER_PATH}\` is an append-only JSON Lines file. Each line is one object. The harness`,
    "writes it at the point where an event occurs; it is not the agent's account of its work.",
    "Telemetry records activity. It does not show that an agent's conclusion is correct.",
    "",
    "## Hook lines",
    "",
    `Written by \`scripts/hooks/ledger-append.sh\` for: ${settings.events.join(", ")}.`,
    "A field that does not apply, or is absent from the payload, is left out.",
    "",
    "| Field | Meaning |",
    "| ----- | ------- |",
    ...HOOK_FIELDS.map(([name, meaning]) => `| \`${name}\` | ${meaning} |`),
    "",
    "## Decision lines",
    "",
    '`{"ts", "event": "Decision", "what", "why"}`, written by',
    '`bash scripts/decision.sh "<what>" "<why>"`, each field cut to 500 characters. The agent',
    "records one when it chooses between approaches. It is the agent's own statement, kept",
    "beside the harness-written lines.",
    "",
    "## RunSummary lines",
    "",
    "Written by the studio after each run it orchestrates, not by a hook:",
    `\`{"event": "RunSummary", ${SUMMARY_FIELDS}}\`. \`models\` are the canonical model ids the`,
    "stream reported and `cost_usd` is the stream's total cost. Token counts are not in the",
    "line; the raw stream at `.work/agent-runs/<run_id>.jsonl` carries `usage`.",
    "",
    "## Reasoning summaries",
    "",
    "A reasoning summary is recorded only when a stream provides one, and is marked absent",
    "otherwise. It is never reconstructed or invented.",
    "",
    ...retentionSection(settings),
    "",
    ...redactionSection(settings),
    "",
  ].join("\n");
}
