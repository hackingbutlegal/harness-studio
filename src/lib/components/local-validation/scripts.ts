import { tokenizeCommand } from "@/lib/adapters/probes";
import type { ReadinessProbe, TargetConfig } from "@/lib/config/target-config";

const HEADER = ["#!/usr/bin/env bash", "set -euo pipefail"];

/**
 * Reads a JSON body on stdin and exits 0 only when the dotted path in argv[1] holds exactly
 * the string in argv[2]. Constant text: config values reach it only as quoted argv.
 */
export const IDENTITY_CHECK_SNIPPET = [
  "const [field, expected] = process.argv.slice(1);",
  "let current;",
  'try { current = JSON.parse(require("node:fs").readFileSync(0, "utf8")); }',
  "catch { process.exit(1); }",
  'for (const key of field.split(".")) {',
  '  if (current === null || typeof current !== "object" || !Object.hasOwn(current, key)) {',
  "    process.exit(1);",
  "  }",
  "  current = current[key];",
  "}",
  "process.exit(current === expected ? 0 : 1);",
].join(" ");

/** Names a readiness probe by its 1-based position and kind, for error messages. */
export function probeLabel(index: number, probe: ReadinessProbe): string {
  return `readiness probe ${index + 1} (${probe.kind})`;
}

/** Single-quotes a value for bash so it is always passed as data, never parsed. */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function script(lines: string[]): string {
  return `${[...HEADER, ...lines].join("\n")}\n`;
}

function requireHandle(cfg: TargetConfig, key: string): string {
  const value = cfg.orchestration.handle[key];
  if (value === undefined || value === "") {
    throw new Error(
      `local-validation: orchestration.handle is missing "${key}" for target "${cfg.id}"; ` +
        `the compose adapter needs both "project" and "file"`,
    );
  }
  return value;
}

function composeCommand(cfg: TargetConfig, action: string): string {
  const project = shellQuote(requireHandle(cfg, "project"));
  const file = shellQuote(requireHandle(cfg, "file"));
  return `${shellQuote(cfg.containerEngine)} compose -p ${project} -f ${file} ${action}`;
}

function runtimeScript(cfg: TargetConfig, compose: () => string[], noRuntime: string): string {
  const { adapter } = cfg.orchestration;
  if (adapter === "compose") {
    return script([`cd ${shellQuote(cfg.repoPath)}`, ...compose()]);
  }
  if (adapter === "no-runtime") {
    return script([`echo ${shellQuote(noRuntime)}`, "exit 0"]);
  }
  throw new Error(
    `local-validation: unknown adapter "${adapter}" for target "${cfg.id}"; ` +
      "expected compose or no-runtime",
  );
}

/** Builds `scripts/lab-up.sh`, which starts the target's runtime. */
export function labUpScript(cfg: TargetConfig): string {
  return runtimeScript(
    cfg,
    () => [composeCommand(cfg, "up -d")],
    "no managed runtime for this target; nothing to start",
  );
}

/** Builds `scripts/stop.sh`, which stops the target's runtime without removing it. */
export function stopScript(cfg: TargetConfig): string {
  return runtimeScript(
    cfg,
    () => [
      "# This is the human's own stack, started by lab-up.sh, so a plain compose stop is correct.",
      composeCommand(cfg, "stop"),
    ],
    "no managed runtime for this target; nothing to stop",
  );
}

function commandLine(command: string, label: string): string {
  try {
    return tokenizeCommand(command).map(shellQuote).join(" ");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `local-validation: ${label} command cannot be tokenized (${message}); ` +
        "probe commands are plain argv with balanced quotes",
    );
  }
}

function probeBody(probe: ReadinessProbe, label: string): string[] {
  if ("command" in probe.run) {
    return [`${commandLine(probe.run.command, label)} || code=$?`];
  }
  const { url, identityField, identityEquals } = probe.run;
  const identityArgs = `-- ${shellQuote(identityField)} ${shellQuote(identityEquals)}`;
  const identityCheck = `node -e ${shellQuote(IDENTITY_CHECK_SNIPPET)} ${identityArgs}`;
  return [
    `body=$(curl -sS -f --max-time 15 --proto =http,https -- ${shellQuote(url)}) || code=$?`,
    `printf '%s\\n' "$body"`,
    "# The identity check requires Node, which runs the studio on this machine. It does the",
    "# same dotted-path lookup as the studio's own probe: exit 0 only on an exact string match.",
    `if [ "$code" -eq 0 ]; then`,
    `  printf '%s' "$body" | ${identityCheck} || code=1`,
    "fi",
  ];
}

function probeBlock(probe: ReadinessProbe, label: string): string[] {
  return [
    `echo ${shellQuote(`== ${probe.kind} ==`)}`,
    "code=0",
    ...probeBody(probe, label),
    `echo "exit=$code"`,
    `if [ "$code" -ne 0 ]; then failed=$((failed + 1)); fi`,
  ];
}

/** Builds `scripts/readiness.sh`, which runs every readiness probe in order. */
export function readinessScript(cfg: TargetConfig): string {
  const total = cfg.readiness.length;
  const lines = [`cd ${shellQuote(cfg.repoPath)}`, "failed=0"];
  for (const [index, probe] of cfg.readiness.entries()) {
    lines.push(...probeBlock(probe, probeLabel(index, probe)));
  }
  if (total === 0) {
    lines.push("echo 'readiness: no probes configured; readiness cannot be established'");
    lines.push("exit 1");
    return script(lines);
  }
  lines.push(`echo "readiness: $failed of ${total} probes failed"`);
  lines.push(`if [ "$failed" -ne 0 ]; then exit 1; fi`);
  return script(lines);
}
