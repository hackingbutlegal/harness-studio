import { createHash } from "node:crypto";
import { USAGE_MODES } from "@/lib/config/studio";
import { isAbsolute } from "node:path";

import { z } from "zod";

import { ADAPTER_NAMES } from "@/lib/adapters/types";
import { contextManagementConfigSchema } from "@/lib/components/context-management/config";
import { deterministicToolsConfigSchema } from "@/lib/components/deterministic-tools/config";
import { externalIntegrationsConfigSchema } from "@/lib/components/external-integrations/config";
import { hooksConfigSchema } from "@/lib/components/hooks/config";
import { memoryConfigSchema } from "@/lib/components/memory/config";
import { modelRoutingConfigSchema } from "@/lib/components/model-routing/config";
import { operationalInterfacesConfigSchema } from "@/lib/components/operational-interfaces/config";
import type { ComponentName } from "@/lib/components/registry";
import { securityBoundariesConfigSchema } from "@/lib/components/security-boundaries/config";
import { skillsConfigSchema } from "@/lib/components/skills/config";
import { telemetryConfigSchema } from "@/lib/components/telemetry/config";

const commandRun = z.object({ command: z.string().min(1) });
const urlRun = z
  .object({
    url: z.string().min(1),
    /** HTTP method; GET when omitted. */
    method: z.enum(["GET", "POST"]).optional(),
    /** Request body, sent as form data; only with `method: "POST"`. */
    body: z.string().optional(),
    /** Exact HTTP status required; any 2xx is required when omitted. */
    expectStatus: z.number().int().min(100).max(599).optional(),
    /** Skip TLS certificate verification (curl `-k`), for self-signed HTTPS; false when omitted. */
    insecureTls: z.boolean().optional(),
    identityField: z.string().min(1),
    identityEquals: z.string().min(1),
  })
  .refine((run) => run.body === undefined || run.method === "POST", {
    message: "body is sent only with method POST",
    path: ["body"],
  });

const readinessProbeSchema = z.object({
  kind: z.enum(["reach", "tool", "normal-operation"]),
  run: z.union([commandRun, urlRun]),
});

const nonEmpty = z.string().min(1);

/** Per-component settings; each entry drives what that component generates and runs. */
const componentsSchema = z
  .object({
    "external-integrations": externalIntegrationsConfigSchema.optional(),
    "operational-interfaces": operationalInterfacesConfigSchema.optional(),
    "context-management": contextManagementConfigSchema.optional(),
    "deterministic-tools": deterministicToolsConfigSchema.optional(),
    hooks: hooksConfigSchema.optional(),
    telemetry: telemetryConfigSchema.optional(),
    memory: memoryConfigSchema.optional(),
    skills: skillsConfigSchema.optional(),
    "model-routing": modelRoutingConfigSchema.optional(),
    "security-boundaries": securityBoundariesConfigSchema.optional(),
  })
  .strict();

const SETTINGS_SCHEMAS: Record<ComponentName, z.ZodType | undefined> = {
  "local-validation": z.array(readinessProbeSchema),
  "external-integrations": externalIntegrationsConfigSchema,
  "operational-interfaces": operationalInterfacesConfigSchema,
  "context-management": contextManagementConfigSchema,
  "deterministic-tools": deterministicToolsConfigSchema,
  memory: memoryConfigSchema,
  hooks: hooksConfigSchema,
  telemetry: telemetryConfigSchema,
  skills: skillsConfigSchema,
  "model-routing": modelRoutingConfigSchema,
  "security-boundaries": securityBoundariesConfigSchema,
};

/** The zod schema of one component's settings; Local Validation's are the readiness probes. */
export function componentConfigSchema(name: ComponentName): z.ZodType | undefined {
  return SETTINGS_SCHEMAS[name];
}

export const TARGET_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export const detectedSchema = z.object({
  packageScripts: z.record(z.string(), z.string()),
  packageManager: z.enum(["pnpm", "npm", "yarn", "none"]),
  languages: z.array(z.string()).max(5),
  languageDirs: z.record(z.string(), z.string()),
  runMethod: z.enum([
    "compose",
    "no-runtime",
    "dev-script",
    "package-task",
    "makefile-task",
    "dockerfile",
  ]),
  instructionFile: z.object({ path: z.string(), existed: z.boolean() }),
  tools: z.object({ semgrep: z.boolean(), just: z.boolean() }),
  originRemote: z.string().nullable(),
  detectedAt: z.string(),
});

export type DetectedFacts = z.infer<typeof detectedSchema>;

export const targetConfigSchema = z.object({
  id: z.string().regex(TARGET_ID_PATTERN, "id must be a slug: letters, digits, _ or -"),
  repoPath: z.string().refine(isAbsolute, "repoPath must be an absolute path"),
  /** The sibling folder `<repo-dir>_studio` (or `_studio_n`) that receives everything the app writes. */
  studioPath: z.string().refine(isAbsolute, "studioPath must be an absolute path"),
  /** How the harness in the studio folder is used; see `USAGE_SUMMARY`. */
  usage: z.enum(USAGE_MODES),
  label: nonEmpty,
  task: nonEmpty,
  agentInstructionFile: nonEmpty,
  hooksFile: nonEmpty,
  orchestration: z.object({
    adapter: z.enum(ADAPTER_NAMES),
    handle: z.record(z.string(), z.string()),
  }),
  readiness: z.array(readinessProbeSchema),
  commandAllowlist: z.array(z.string()),
  containerEngine: z.enum(["docker", "podman"]),
  components: componentsSchema.optional(),
  detected: detectedSchema.optional(),
});

export type TargetConfig = z.infer<typeof targetConfigSchema>;
export type ReadinessProbe = z.infer<typeof readinessProbeSchema>;
export type ComponentsConfig = z.infer<typeof componentsSchema>;

/**
 * Validates untrusted input as a target configuration.
 *
 * Args:
 *   raw: Parsed JSON or any other unvalidated value.
 *
 * Returns:
 *   The validated configuration.
 *
 * Throws:
 *   ZodError whose message names each failing field path.
 */
export function parseTargetConfig(raw: unknown): TargetConfig {
  return targetConfigSchema.parse(raw);
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value).toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const body = entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`);
    return `{${body.join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * Hashes only the fields that drive command execution, so a change to any of
 * them can be detected and re-approved. Used by the mirror-mismatch re-confirmation
 * flow (spec Safety), wired in Plan 2.
 *
 * Args:
 *   cfg: The target configuration.
 *
 * Returns:
 *   Hex sha256 over a key-sorted serialization of `orchestration`, `readiness`,
 *   `commandAllowlist`, `containerEngine` and, when present, `components`.
 */
export function executionFieldsHash(cfg: TargetConfig): string {
  const { orchestration, readiness, commandAllowlist, containerEngine, components } = cfg;
  const serialized = stableStringify({
    orchestration,
    readiness,
    commandAllowlist,
    containerEngine,
    ...(components === undefined ? {} : { components }),
  });
  return createHash("sha256").update(serialized).digest("hex");
}
