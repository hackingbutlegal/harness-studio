import type { TargetConfig } from "@/lib/config/target-config";
import type { Runner } from "@/lib/evidence/git";

/** The registered adapter names; `orchestration.adapter` must be one of them. */
export const ADAPTER_NAMES = ["compose", "no-runtime"] as const;

export type AdapterName = (typeof ADAPTER_NAMES)[number];

/** Container label key that marks every resource a run started. */
export const RUN_LABEL = "io.harness-studio.run";

const RUN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export interface StartResult {
  runId: string;
  label: string;
}

export interface StatusResult {
  running: boolean;
  detail: string;
}

export interface ProbeResult {
  kind: string;
  ok: boolean;
  output: string;
  /** Set when the runner killed the command at its time limit, so `output` is partial. */
  timedOut?: true;
}

/** Starts, stops and probes a target's runtime. */
export interface Adapter {
  start(cfg: TargetConfig, runId: string, run: Runner): Promise<StartResult>;
  stop(cfg: TargetConfig, runId: string, run: Runner): Promise<void>;
  status(cfg: TargetConfig, run: Runner): Promise<StatusResult>;
  readiness(cfg: TargetConfig, run: Runner): Promise<ProbeResult[]>;
}

/**
 * Builds the `key=value` run label after checking that `runId` is a slug.
 *
 * Args:
 *   runId: The run identifier; it ends up in file paths and filter arguments.
 *
 * Returns:
 *   `io.harness-studio.run=<runId>`.
 *
 * Throws:
 *   Error when `runId` is not a slug of 1-64 letters, digits, `_` or `-`.
 */
export function runLabel(runId: string): string {
  if (!RUN_ID_PATTERN.test(runId)) {
    throw new Error(
      `invalid runId ${JSON.stringify(runId)}: use 1-64 letters, digits, _ or -, ` +
        "starting with a letter or digit",
    );
  }
  return `${RUN_LABEL}=${runId}`;
}
