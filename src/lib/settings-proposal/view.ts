/**
 * The read-tier view behind "Copy prompt": the copy variant of the prompt for one
 * component, with the code graph hints when an index exists. Never indexes.
 */
import { BadRequestError } from "@/lib/api/errors";
import { configFor, type HandlerDeps } from "@/lib/api/handlers";
import { COMPONENT_NAMES, getComponent, type ComponentName } from "@/lib/components/registry";
import { codeGraphContext } from "@/lib/settings-proposal/code-graph/query";
import { proposalPrompt } from "@/lib/settings-proposal/prompt";

export interface PromptView {
  component: ComponentName;
  prompt: string;
  codeGraph: { available: boolean; reason: string | null };
}

/**
 * Throws:
 *   BadRequestError for an unknown component; NotFoundError for an unknown target.
 */
export async function promptView(
  deps: HandlerDeps,
  targetId: string,
  component: string,
): Promise<PromptView> {
  if (!(COMPONENT_NAMES as readonly string[]).includes(component)) {
    throw new BadRequestError(
      `unknown component ${JSON.stringify(component)}; one of ${COMPONENT_NAMES.join(", ")}`,
    );
  }
  const name = component as ComponentName;
  const cfg = await configFor(deps, targetId);
  const node = getComponent(name);
  const graph = await codeGraphContext(deps, cfg, node.propose.codeGraphConcepts);
  const prompt = proposalPrompt(
    { component: node, cfg, ...(graph.available ? { codeGraph: graph.text } : {}) },
    "copy",
  );
  return {
    component: name,
    prompt,
    codeGraph: { available: graph.available, reason: graph.reason },
  };
}
