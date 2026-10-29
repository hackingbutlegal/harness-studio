import type { HandlerDeps } from "@/lib/api/handlers";
import type { GenCtx } from "@/lib/components/types";
import type { TargetConfig } from "@/lib/config/target-config";

/** Generation context: generated files are read from the studio folder, facts from the repo. */
export function genContext(deps: HandlerDeps, cfg: TargetConfig): GenCtx {
  return {
    cfg,
    readFile: (p) => deps.readRepoFile(cfg.studioPath, p),
    readTarget: (p) => deps.readRepoFile(cfg.repoPath, p),
  };
}
