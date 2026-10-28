import { BadRequestError } from "@/lib/api/errors";
import { COMPONENT_NAMES, getComponent, type ComponentName } from "@/lib/components/registry";
import type { TargetConfig } from "@/lib/config/target-config";
import { planChanges, type GenerationPlan } from "@/lib/generation/apply";
import type { FileChange } from "@/lib/generation/diff";

/** A plan for several components, with the paths each one changes. */
export type BuildPlan = GenerationPlan & {
  components: { component: ComponentName; paths: string[] }[];
};

/**
 * Orders every component so a component comes after the ones it depends on.
 *
 * Returns:
 *   Component names, topological over `dependsOn`; ties keep `COMPONENT_NAMES` order.
 *
 * Throws:
 *   Error if `dependsOn` forms a cycle.
 */
export function buildOrder(): ComponentName[] {
  const order: ComponentName[] = [];
  const placed = new Set<string>();
  while (order.length < COMPONENT_NAMES.length) {
    const next = COMPONENT_NAMES.find(
      (name) => !placed.has(name) && getComponent(name).dependsOn.every((dep) => placed.has(dep)),
    );
    if (next === undefined) {
      throw new Error("component dependencies form a cycle; fix dependsOn in the registry");
    }
    placed.add(next);
    order.push(next);
  }
  return order;
}

function requireSettings(components: ComponentName[], cfg: TargetConfig): void {
  const configured: Record<string, unknown> = cfg.components ?? {};
  for (const name of components) {
    if (name !== "local-validation" && configured[name] === undefined) {
      throw new BadRequestError(
        `build plan: ${name} has no saved settings for target "${cfg.id}"; save its settings ` +
          "on the Build page, or leave it out of the build",
      );
    }
  }
}

/**
 * Plans several components as one content-addressed plan.
 *
 * Components are planned in dependency order. Each one reads the files as earlier
 * components in the same build would leave them, so two components that edit one file
 * (for example `CLAUDE.md`) stack their changes. The stored `before` of a path is its
 * content on disk.
 *
 * Args:
 *   components: The components to plan. Order does not matter.
 *   cfg: The target config.
 *   readFile: Reads a repo-relative path from disk, or `null` when absent.
 *
 * Returns:
 *   The merged plan and, per component, the paths it changes.
 *
 * Throws:
 *   BadRequestError naming the first requested component with no saved settings.
 */
export async function composeBuildPlan(
  components: ComponentName[],
  cfg: TargetConfig,
  readFile: (p: string) => Promise<string | null>,
): Promise<BuildPlan> {
  const requested = buildOrder().filter((name) => components.includes(name));
  requireSettings(requested, cfg);
  const overlay = new Map<string, string>();
  const merged = new Map<string, FileChange>();
  const perComponent: BuildPlan["components"] = [];
  const overlayRead = async (p: string) => overlay.get(p) ?? readFile(p);
  for (const name of requested) {
    const plan = await getComponent(name).plan({ cfg, readFile: overlayRead });
    for (const change of plan.changes) {
      const first = merged.get(change.path);
      merged.set(change.path, {
        path: change.path,
        before: first === undefined ? change.before : first.before,
        after: change.after,
      });
      overlay.set(change.path, change.after);
    }
    perComponent.push({ component: name, paths: plan.changes.map((c) => c.path) });
  }
  return { ...planChanges([...merged.values()]), components: perComponent };
}
