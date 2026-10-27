import type { ReadinessProbe, TargetConfig } from "@/lib/config/target-config";

const HEADER = ["#!/usr/bin/env bash", "set -euo pipefail"];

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

function probeBody(probe: ReadinessProbe): string[] {
  if ("command" in probe.run) {
    return [`bash -c ${shellQuote(probe.run.command)} || code=$?`];
  }
  const { url, identityField, identityEquals } = probe.run;
  return [
    `body=$(curl -sS --max-time 15 --proto =http,https -- ${shellQuote(url)}) || code=$?`,
    `printf '%s\\n' "$body"`,
    "# Best-effort text check: the field name and the expected value both appear in the body.",
    "# It does not parse JSON, so it cannot prove the value belongs to that field.",
    `if [ "$code" -eq 0 ]; then`,
    `  grep -qF -- ${shellQuote(`"${identityField}"`)} <<<"$body" &&`,
    `    grep -qF -- ${shellQuote(identityEquals)} <<<"$body" || code=1`,
    "fi",
  ];
}

function probeBlock(probe: ReadinessProbe): string[] {
  return [
    `echo ${shellQuote(`== ${probe.kind} ==`)}`,
    "code=0",
    ...probeBody(probe),
    `echo "exit=$code"`,
    `if [ "$code" -ne 0 ]; then failed=$((failed + 1)); fi`,
  ];
}

/** Builds `scripts/readiness.sh`, which runs every readiness probe in order. */
export function readinessScript(cfg: TargetConfig): string {
  const total = cfg.readiness.length;
  const lines = [`cd ${shellQuote(cfg.repoPath)}`, "failed=0"];
  for (const probe of cfg.readiness) {
    lines.push(...probeBlock(probe));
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
