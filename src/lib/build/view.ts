import { z } from "zod";

import { configFor, type HandlerDeps } from "@/lib/api/handlers";
import { genContext } from "@/lib/api/gen-context";
import { agentProposalOf, decisionsOf, missingOf, proposalOf } from "@/lib/api/views";
import { buildOrder, recommend, type Recommendation } from "@/lib/build/recommend";
import { getComponent, type ComponentName } from "@/lib/components/registry";
import type { Decision, Proposal } from "@/lib/components/types";
import type { ProposalRecord } from "@/lib/settings-proposal/record";
import {
  componentConfigSchema,
  type DetectedFacts,
  type TargetConfig,
} from "@/lib/config/target-config";

export interface BuildComponentView {
  recommendation: Recommendation;
  decisions: Decision[];
  /** JSON Schema (draft 2020-12) of the component's settings; null when it has none. */
  schema: unknown;
  /** The settings stored in the config; null when unset. */
  saved: unknown;
  proposal: Proposal;
  /** The verified record of the last Claude settings proposal; null when none or untrusted. */
  agentProposal: ProposalRecord | null;
  agentProposalError?: string;
  missing: string[];
}

export interface BuildView {
  targetId: string;
  repoPath: string;
  /** Where every file the Build page writes lands. */
  studioPath: string;
  label: string;
  task: string;
  facts: string;
  components: BuildComponentView[];
}

/**
 * Describes the detected repo facts in one plain sentence.
 *
 * Args:
 *   detected: Facts stored by detection, if any.
 *   adapter: The adapter the target's orchestration uses; when it differs from the detected
 *     run method the sentence says the run method is not confirmed.
 *
 * Returns:
 *   A comma-separated summary, or a hint to detect again when nothing was stored.
 */
export function factsSentence(detected: DetectedFacts | undefined, adapter: string): string {
  if (detected === undefined) return "nothing detected yet; detect again from the Targets page";
  const parts: string[] = [];
  if (detected.languages.length > 0) parts.push(detected.languages.join(", "));
  if (detected.packageManager !== "none") parts.push(detected.packageManager);
  if (detected.runMethod !== adapter) parts.push("run method not confirmed");
  else if (detected.runMethod === "compose") parts.push("compose file");
  else if (detected.runMethod === "no-runtime") parts.push("no compose file");
  const scripts = Object.keys(detected.packageScripts);
  if (scripts.length > 0) parts.push(`package scripts: ${scripts.join(", ")}`);
  return parts.join(", ");
}

function savedOf(name: ComponentName, cfg: TargetConfig): unknown {
  if (name === "local-validation") return cfg.readiness.length > 0 ? cfg.readiness : null;
  return cfg.components?.[name] ?? null;
}

function schemaOf(name: ComponentName): unknown {
  const schema = componentConfigSchema(name);
  if (schema === undefined) return null;
  return z.toJSONSchema(schema, { target: "draft-2020-12" });
}

/**
 * Builds the Build page view: each component in build order with its recommendation,
 * decisions, settings schema, saved settings, proposal and missing files.
 *
 * Throws:
 *   NotFoundError when no config is stored for `targetId`.
 */
export async function buildView(deps: HandlerDeps, targetId: string): Promise<BuildView> {
  const cfg = await configFor(deps, targetId);
  const ctx = genContext(deps, cfg);
  const missingBy = new Map<ComponentName, string[]>();
  for (const name of buildOrder()) missingBy.set(name, await missingOf(getComponent(name), ctx));
  const built = new Set<string>();
  for (const [name, missing] of missingBy) if (missing.length === 0) built.add(name);
  const components: BuildComponentView[] = [];
  for (const recommendation of recommend(cfg, built)) {
    const name = recommendation.component;
    const component = getComponent(name);
    components.push({
      recommendation,
      decisions: decisionsOf(component),
      schema: schemaOf(name),
      saved: savedOf(name, cfg),
      proposal: proposalOf(component, cfg),
      ...(await agentProposalOf(deps, cfg, name)),
      missing: missingBy.get(name) ?? [],
    });
  }
  return {
    targetId,
    repoPath: cfg.repoPath,
    studioPath: cfg.studioPath,
    label: cfg.label,
    task: cfg.task,
    facts: factsSentence(cfg.detected, cfg.orchestration.adapter),
    components,
  };
}
