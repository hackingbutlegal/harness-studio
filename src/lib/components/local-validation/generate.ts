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
  const { url, method, expectStatus, identityField, identityEquals, insecureTls } = probe.run;
  const target = insecureTls === true ? `${text(url)} (TLS certificate not verified)` : text(url);
  const request = method === "POST" ? `POSTs to ${target}` : `fetches ${target}`;
  const expects =
    expectStatus === undefined ? "expects field" : `expects HTTP ${expectStatus} with field`;
  return (
    `- ${probe.kind}: ${request} and ${expects} "${text(identityField)}" ` +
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

function describeNormalOperation(probe: ReadinessProbe): string {
  if ("command" in probe.run) {
    return (
      `The configured normal-operation probe runs \`${text(probe.run.command)}\`; it must ` +
      "exit 0 only when the app's dependency chain works."
    );
  }
  const { url, method, expectStatus, identityField, identityEquals } = probe.run;
  const status = expectStatus === undefined ? "any 2xx status" : `HTTP ${expectStatus}`;
  return (
    `The configured normal-operation probe sends \`${method ?? "GET"} ${text(url)}\` and ` +
    `passes only on ${status} with \`${text(identityField)}\` equal to ` +
    `\`${text(identityEquals)}\`. That answer must come only from a working dependency chain.`
  );
}

function normalOperationGuide(cfg: TargetConfig): string[] {
  const probes = cfg.readiness.filter((p) => p.kind === "normal-operation");
  const described =
    probes.length === 0
      ? [
          "No normal-operation probe is configured; add one. It should be a harmless request " +
            "that only succeeds when the app's dependency chain works, e.g. an authenticated " +
            "endpoint with known-bad credentials that must return the app's own structured " +
            "error with its expected status.",
        ]
      : probes.map(describeNormalOperation);
  return [
    ...described,
    "",
    "A URL probe may set `method` (GET or POST), a form `body` (POST only) and `expectStatus`",
    "(the exact HTTP status; without it any 2xx passes), plus the identity field that must match.",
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
    "",
    ...normalOperationGuide(cfg),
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
    "These recipes operate on YOUR stack (started by you, adopted by the studio: status and " +
      `readiness only). Runs the studio starts itself carry \`${RUN_LABEL}=<runId>\` and are ` +
      "torn down through the Lab API, never by these scripts. `bash scripts/stop.sh` stops " +
      "the stack you started.",
    "",
    "### Stop conditions",
    "",
    "- When something outside the boundary is needed, stop and report instead of escalating.",
    "- A blocked readiness is a result, not a failure to fix: record it and stop.",
  ];
}

/**
 * The import line that loads the repo's own instruction file into a session started from the
 * studio folder, with the sentence that explains it; empty when the repo has none.
 */
function repoInstructionsSection(cfg: TargetConfig, repoHasInstructions: boolean): string[] {
  if (!repoHasInstructions) return [];
  return [
    `@${cfg.repoPath}/${cfg.agentInstructionFile}`,
    "",
    "The line above imports the repo's own instruction file, so its rules load in a session",
    "started from this studio folder.",
    "",
  ];
}

/**
 * Builds the Local Validation section for the target's agent instruction file.
 *
 * Args:
 *   cfg: The target configuration. Its values are inserted as plain text.
 *   repoHasInstructions: Whether the repo has its own `agentInstructionFile`; when it does,
 *     the section starts by importing it.
 *
 * Returns:
 *   Markdown, deterministic for its inputs, without the surrounding markers.
 *
 * Throws:
 *   Error if any configuration value contains a harness-studio marker.
 */
export function instructionBody(cfg: TargetConfig, repoHasInstructions: boolean): string {
  const body = [
    "## Local validation",
    "",
    ...repoInstructionsSection(cfg, repoHasInstructions),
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
