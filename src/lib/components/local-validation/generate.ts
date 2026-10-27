import { RUN_LABEL } from "@/lib/adapters/types";
import { REQUIRED_KINDS } from "@/lib/components/local-validation/readiness";
import { probeLabel } from "@/lib/components/local-validation/scripts";
import type { ReadinessProbe, TargetConfig } from "@/lib/config/target-config";

const MARKER_PATTERN = /<!-- \/?harness-studio/;
const LINE_TERMINATORS = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/g;

function text(value: string): string {
  return value.replace(LINE_TERMINATORS, " ");
}

function probeLine(probe: ReadinessProbe): string {
  if ("command" in probe.run) {
    return `- ${probe.kind}: runs ${text(probe.run.command)}`;
  }
  const { url, identityField, identityEquals } = probe.run;
  return (
    `- ${probe.kind}: fetches ${text(url)} and expects field "${text(identityField)}" ` +
    `to be ${text(identityEquals)}`
  );
}

function runtimeSection(cfg: TargetConfig): string[] {
  const handle = Object.entries(cfg.orchestration.handle).map(
    ([key, value]) => `- handle ${text(key)}: ${text(value)}`,
  );
  return [
    "### Runtime",
    "",
    `- adapter: ${text(cfg.orchestration.adapter)}`,
    `- container engine: ${cfg.containerEngine}`,
    ...handle,
    "- start with `bash scripts/lab-up.sh`; stop with `bash scripts/stop.sh`",
  ];
}

function toolsSection(cfg: TargetConfig): string[] {
  const tools = cfg.commandAllowlist.map((tool) => `- ${text(tool)}`);
  return [
    "### Tools",
    "",
    "Only these commands are allowed:",
    "",
    ...(tools.length === 0 ? ["- (none configured)"] : tools),
  ];
}

function readinessSection(cfg: TargetConfig): string[] {
  const missing = REQUIRED_KINDS.filter((kind) => !cfg.readiness.some((p) => p.kind === kind));
  return [
    "### Expected readiness result",
    "",
    "Run `bash scripts/readiness.sh`. It runs these probes in order:",
    "",
    ...cfg.readiness.map(probeLine),
    ...missing.map((kind) => `- ${kind}: no probe configured, so readiness cannot be established`),
    "",
    "Readiness is established only when all three probes (reach, tool, normal-operation) pass.",
    "Reach passing while normal-operation fails is `blocked`: the app answers but a dependency",
    "in its chain is down. An HTTP 200 or a running container is not readiness.",
    "",
    "Probe commands are plain argv: no pipes, globs, or `$VAR`. Quotes only group words.",
  ];
}

function probeHosts(cfg: TargetConfig): string[] {
  const hosts: string[] = [];
  for (const [index, probe] of cfg.readiness.entries()) {
    if ("command" in probe.run) {
      continue;
    }
    if (!URL.canParse(probe.run.url)) {
      throw new Error(
        `local-validation: ${probeLabel(index, probe)} url ${JSON.stringify(probe.run.url)} ` +
          "does not parse; use an absolute http:// or https:// url",
      );
    }
    const { host } = new URL(probe.run.url);
    if (!hosts.includes(host)) {
      hosts.push(host);
    }
  }
  return hosts;
}

function boundarySections(cfg: TargetConfig): string[] {
  const hosts = probeHosts(cfg);
  return [
    "### Boundary",
    "",
    `- filesystem: ${text(cfg.repoPath)} only`,
    `- network: only ${hosts.length === 0 ? "localhost" : text(hosts.join(", "))}`,
    "",
    "### Credentials",
    "",
    "Use only known-bad or seeded credentials; never real ones.",
    "",
    "### Owned resources",
    "",
    `Containers this harness starts carry the label \`${RUN_LABEL}=<runId>\`.`,
    "Adopted resources, which lack that label, are never stopped or removed.",
    "",
    "### Stop conditions",
    "",
    "- When something outside the boundary is needed, stop and report instead of escalating.",
    "- A blocked readiness is a result, not a failure to fix: record it and stop.",
  ];
}

/**
 * Builds the Local Validation section for the target's agent instruction file.
 *
 * Args:
 *   cfg: The target configuration. Its values are inserted as plain text.
 *
 * Returns:
 *   Markdown, deterministic for a given `cfg`, without the surrounding markers.
 *
 * Throws:
 *   Error if any configuration value contains a harness-studio marker.
 */
export function instructionBody(cfg: TargetConfig): string {
  const body = [
    "## Local validation",
    "",
    ...runtimeSection(cfg),
    "",
    ...toolsSection(cfg),
    "",
    ...readinessSection(cfg),
    "",
    ...boundarySections(cfg),
  ].join("\n");
  if (MARKER_PATTERN.test(body)) {
    throw new Error(
      `local-validation: a value in the config for target "${cfg.id}" contains ` +
        "a harness-studio marker; remove it so the generated marker block stays well-formed",
    );
  }
  return body;
}

/** The initial `.work/setup-record.md`, before any evaluation has run. */
export function initialSetupRecord(): string {
  return [
    "# local-validation",
    "",
    "target_revision: (not yet evaluated)",
    "",
    "## Observed",
    "- (not yet evaluated)",
    "",
    "## Interpreted",
    "- (not yet evaluated)",
    "",
    "## Open questions",
    "- (not yet evaluated)",
    "",
    "## Limit",
    "- (not yet evaluated)",
    "",
  ].join("\n");
}
