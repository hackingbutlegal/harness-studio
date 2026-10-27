import { runProbe, runProbes } from "@/lib/adapters/probes";
import { runLabel, type Adapter } from "@/lib/adapters/types";

/**
 * Adapter for targets with no runtime to manage: `start` and `stop` run
 * nothing, while `status` and `readiness` still probe the target.
 */
export const noRuntimeAdapter: Adapter = {
  start: async (_cfg, runId) => ({ runId, label: runLabel(runId) }),
  stop: async () => {},
  status: async (cfg, run) => {
    const reach = cfg.readiness.find((probe) => probe.kind === "reach");
    if (reach === undefined) {
      return { running: false, detail: "no reach probe configured" };
    }
    const result = await runProbe(cfg, reach, run);
    return { running: result.ok, detail: result.output };
  },
  readiness: runProbes,
};
