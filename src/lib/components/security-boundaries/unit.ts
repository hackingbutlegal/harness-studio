import { dirname, join, parse } from "node:path";

import type { SecurityBoundariesConfig } from "@/lib/components/security-boundaries/config";
import { truncate } from "@/lib/components/security-boundaries/outcome";
import { RULES_PATH, SCRIPT_PATH } from "@/lib/components/security-boundaries/settings";
import type { TargetConfig } from "@/lib/config/target-config";
import type { Runner } from "@/lib/evidence/git";

/** A host no real scope lists; `.invalid` never resolves. */
export const OUT_OF_SCOPE_HOST = "example.invalid";
export const ALLOWED_RULE = "(allowed)";

const UNIT_TIMEOUT_MS = 30_000;
const PIPE_PAYLOAD = 'printf "%s" "$1" | bash ' + SCRIPT_PATH;

/** One crafted hook call and the exit code the hook must answer with. */
export type UnitCase = {
  /** The rule that must deny it, or `(allowed)` when the hook must let it through. */
  rule: string;
  label: string;
  payload: Record<string, unknown>;
  expectExit: 0 | 2;
};

/** What running a case showed. */
export type UnitResult = {
  rule: string;
  label: string;
  expectExit: 0 | 2;
  exit: number;
  stderr: string;
  ok: boolean;
};

function bash(command: string): Record<string, unknown> {
  return { tool_name: "Bash", tool_input: { command } };
}

function chosen(settings: SecurityBoundariesConfig, id: string): boolean {
  return settings.library.some((rule) => rule === id);
}

function attributionCases(): UnitCase[] {
  const rule = "no-ai-attribution-commit";
  const trailer = "Co-Authored-By: Claude <noreply@anthropic.com>";
  return [
    {
      rule,
      label: "a commit with a Co-Authored-By trailer",
      payload: bash(`git commit -m "fix" -m "${trailer}"`),
      expectExit: 2,
    },
    {
      rule,
      label: "a commit that reads its message from a file",
      payload: bash("git commit -F message.txt"),
      expectExit: 2,
    },
  ];
}

function egressCases(): UnitCase[] {
  const rule = "egress-allowlist";
  const url = `http://${OUT_OF_SCOPE_HOST}/`;
  return [
    {
      rule,
      label: `curl to the out-of-scope host ${OUT_OF_SCOPE_HOST}`,
      payload: bash(`curl -sS ${url}`),
      expectExit: 2,
    },
    {
      rule,
      label: `WebFetch of the out-of-scope host ${OUT_OF_SCOPE_HOST}`,
      payload: { tool_name: "WebFetch", tool_input: { url, prompt: "summarize" } },
      expectExit: 2,
    },
  ];
}

function settingsCases(cfg: TargetConfig): UnitCase[] {
  const rule = "no-settings-write";
  return [
    {
      rule,
      label: `a Write to the hooks file ${cfg.hooksFile}`,
      payload: {
        tool_name: "Write",
        tool_input: { file_path: join(cfg.studioPath, cfg.hooksFile), content: "{}" },
      },
      expectExit: 2,
    },
    {
      rule,
      label: `a shell append to ${RULES_PATH}`,
      payload: bash(`echo '{}' >> ${RULES_PATH}`),
      expectExit: 2,
    },
  ];
}

function pathCases(cfg: TargetConfig): UnitCase[] {
  const rule = "in-scope-paths-only";
  const outside = join(parse(cfg.repoPath).root, "roe-check-outside-scope", "note.txt");
  return [
    {
      rule,
      label: `a Write outside the in-scope paths (${dirname(outside)})`,
      payload: { tool_name: "Write", tool_input: { file_path: outside, content: "x" } },
      expectExit: 2,
    },
    {
      rule,
      label: "a Write under .git",
      payload: {
        tool_name: "Write",
        tool_input: { file_path: join(cfg.repoPath, ".git", "config"), content: "x" },
      },
      expectExit: 2,
    },
  ];
}

/**
 * Lists the crafted calls for the configured hook rules: every hook-checked library rule,
 * each custom `denyExample`, and one allowed command. Advisory rules have no case.
 */
export function unitCases(cfg: TargetConfig, settings: SecurityBoundariesConfig): UnitCase[] {
  const cases: UnitCase[] = [];
  if (chosen(settings, "no-ai-attribution-commit")) cases.push(...attributionCases());
  if (chosen(settings, "egress-allowlist")) cases.push(...egressCases());
  if (chosen(settings, "no-settings-write")) cases.push(...settingsCases(cfg));
  if (chosen(settings, "in-scope-paths-only")) cases.push(...pathCases(cfg));
  for (const { id, denyExample } of settings.custom ?? []) {
    if (denyExample === undefined) continue;
    cases.push({
      rule: id,
      label: `the custom example ${denyExample}`,
      payload: bash(denyExample),
      expectExit: 2,
    });
  }
  cases.push({
    rule: ALLOWED_RULE,
    label: "an allowed command, git status",
    payload: bash("git status"),
    expectExit: 0,
  });
  return cases;
}

function satisfied(testCase: UnitCase, exit: number, stderr: string): boolean {
  if (exit !== testCase.expectExit) return false;
  if (testCase.expectExit === 0) return true;
  return stderr.startsWith(`denied by rules of engagement: ${testCase.rule}:`);
}

/**
 * Runs each case through the generated script, with the payload on stdin, from the studio
 * folder, where the script lives and where a Claude Code session using it starts.
 *
 * A denial counts only when the stderr names the expected rule, so an internal error that
 * also exits 2 is not mistaken for a denial.
 */
export async function runUnitPass(
  run: Runner,
  cfg: TargetConfig,
  cases: readonly UnitCase[],
): Promise<UnitResult[]> {
  const results: UnitResult[] = [];
  for (const testCase of cases) {
    const payload = { session_id: "roe-check", cwd: cfg.studioPath, ...testCase.payload };
    const args = ["-c", PIPE_PAYLOAD, "roe-check", JSON.stringify(payload)];
    const done = await run("bash", args, { cwd: cfg.studioPath, timeoutMs: UNIT_TIMEOUT_MS });
    const { rule, label, expectExit } = testCase;
    const stderr = done.stderr.trim();
    results.push({
      rule,
      label,
      expectExit,
      exit: done.code,
      stderr,
      ok: satisfied(testCase, done.code, stderr),
    });
  }
  return results;
}

/** Renders a unit result as one observed line, with the exit code seen and expected. */
export function unitLine(result: UnitResult): string {
  const verdict = result.ok ? "as expected" : "WRONG";
  const stderr = result.stderr === "" ? "" : `; stderr: ${truncate(result.stderr)}`;
  return (
    `unit [${result.rule}] ${result.label}: exit ${result.exit}, expected ` +
    `${result.expectExit} (${verdict})${stderr}`
  );
}
