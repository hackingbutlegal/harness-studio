import { join } from "node:path";

import { LEDGER_SCRIPT } from "@/lib/components/telemetry/script";
import { truncate } from "@/lib/components/telemetry/outcome";
import type { EvalCtx } from "@/lib/components/types";

/** Relative to `.work/`: where the probe's single ledger line lands. */
export const PROBE_WORK = "telemetry/redaction-probe.jsonl";
const PROBE_TIMEOUT_MS = 15_000;
const SECRETS = ["abc123", "hunter2"] as const;
const MASK = "[redacted]";

const PAYLOAD = JSON.stringify({
  session_id: "redaction-probe",
  cwd: "/probe",
  hook_event_name: "PostToolUse",
  tool_name: "Bash",
  tool_use_id: "toolu_redaction_probe",
  tool_input: { command: "curl -H 'Authorization: Bearer abc123' https://example.invalid/login" },
  tool_response: {
    stdout: "request sent with Authorization: Bearer abc123 and password=hunter2",
    stderr: "",
  },
  duration_ms: 1,
});

export type ProbeResult =
  | { kind: "masked"; line: string; path: string }
  | { kind: "leaked"; line: string; path: string }
  | { kind: "unwritten"; reason: string; path: string | undefined };

/**
 * Pipes a crafted PostToolUse payload, with a Bearer token and a password in it, through the
 * generated ledger writer in the studio folder into a probe ledger under `<studio>/.work`,
 * and reads the written line back.
 *
 * The payload reaches the writer as a quoted positional parameter of `bash -c`, because the
 * process runner has no stdin option; no value is spliced into the command text.
 *
 * Returns:
 *   `masked` when the line holds `[redacted]` and neither secret, `leaked` when a secret is
 *   present or the mask is absent, `unwritten` when the writer did not run or wrote nothing.
 */
export async function probeRedaction(ctx: EvalCtx): Promise<ProbeResult> {
  const { studioPath } = ctx.cfg;
  let path: string;
  try {
    path = await ctx.writeWorkFile(PROBE_WORK, "");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      kind: "unwritten",
      reason: `could not reset .work/${PROBE_WORK}: ${message}`,
      path: undefined,
    };
  }
  const script = 'printf "%s" "$1" | bash "$2" "$3"';
  const ledger = join(studioPath, ".work", PROBE_WORK);
  const args = ["-c", script, "probe", PAYLOAD, LEDGER_SCRIPT, ledger];
  const result = await ctx.run("bash", args, { cwd: studioPath, timeoutMs: PROBE_TIMEOUT_MS });
  const written = ((await ctx.readFile(`.work/${PROBE_WORK}`)) ?? "").trim();
  if (result.code !== 0 || written === "") {
    const wrote = written === "" ? "no line" : "a line";
    const reason = `bash ${LEDGER_SCRIPT} exited ${result.code} and wrote ${wrote}: ${truncate(result.stderr.trim())}`;
    return { kind: "unwritten", reason, path };
  }
  return { kind: isMasked(written) ? "masked" : "leaked", line: written, path };
}

function isMasked(line: string): boolean {
  return line.includes(MASK) && !SECRETS.some((secret) => line.includes(secret));
}
