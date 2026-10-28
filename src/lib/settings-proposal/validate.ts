/**
 * Validates settings a Claude run proposed: zod first (the refinements the JSON schema cannot
 * carry), then the component's cross-checks, then every leaf tagged as proposed by Claude.
 * Nothing here writes the config; the user saves through the normal path.
 */
import type { z } from "zod";

import { leafPointers, pointerSegment } from "@/lib/components/proposal";
import type { CrossCheckId, Proposal } from "@/lib/components/types";
import type { ComponentName } from "@/lib/components/registry";
import { componentConfigSchema } from "@/lib/config/target-config";
import { runCrossChecks, type CheckIo } from "@/lib/settings-proposal/cross-checks";

export type ProposalIssue = { pointer: string; message: string };

export type ValidatedSettings = {
  /** The zod-stripped value when it parsed, else the raw value so the form shows what came back. */
  settings: unknown;
  /** True when zod accepted the settings and no cross-check reported an error. */
  valid: boolean;
  errors: Record<string, string>;
  warnings: Record<string, string>;
  sources: Proposal["sources"];
};

/** Turns zod issues into pointer-keyed messages, keeping the first message per pointer. */
export function issuesToPointers(issues: readonly z.core.$ZodIssue[]): ProposalIssue[] {
  const seen = new Set<string>();
  const out: ProposalIssue[] = [];
  for (const issue of issues) {
    const pointer = issue.path.map((segment) => `/${pointerSegment(String(segment))}`).join("");
    if (seen.has(pointer)) continue;
    seen.add(pointer);
    out.push({ pointer, message: issue.message });
  }
  return out;
}

/** Wraps settings as a proposal whose every leaf a Claude run proposed. */
export function agentProposal(settings: unknown): Proposal {
  if (settings === undefined) return { settings, sources: {} };
  const sources: Proposal["sources"] = {};
  for (const pointer of leafPointers(settings)) sources[pointer] = "agent";
  return { settings, sources };
}

function byPointer(issues: readonly ProposalIssue[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of issues) out[issue.pointer] ??= issue.message;
  return out;
}

/**
 * Validates proposed settings for one component. Cross-checks run only when zod accepts the
 * value, since they narrow to the component's type. A component without a schema yields one
 * error at the root.
 */
export async function validateProposed(
  name: ComponentName,
  settings: unknown,
  io: CheckIo,
  crossChecks: readonly CrossCheckId[],
): Promise<ValidatedSettings> {
  const schema = componentConfigSchema(name);
  const sources = agentProposal(settings).sources;
  if (schema === undefined) {
    const errors = { "": `${name} has no settings to propose` };
    return { settings, valid: false, errors, warnings: {}, sources };
  }
  const parsed = schema.safeParse(settings);
  if (!parsed.success) {
    const errors = byPointer(issuesToPointers(parsed.error.issues));
    return { settings, valid: false, errors, warnings: {}, sources };
  }
  const findings = await runCrossChecks(crossChecks, parsed.data, io);
  const errors = byPointer(findings.filter((f) => f.level === "error"));
  const warnings = byPointer(findings.filter((f) => f.level === "warning"));
  return {
    settings: parsed.data,
    valid: Object.keys(errors).length === 0,
    errors,
    warnings,
    sources: agentProposal(parsed.data).sources,
  };
}
