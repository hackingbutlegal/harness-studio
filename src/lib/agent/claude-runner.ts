/**
 * The production agent runner: spawns the user's installed Claude Code headlessly and parses
 * its `stream-json` output. Built in the agent-runner slice; this stub keeps the wiring typed.
 */
import type { AgentRunner, ClaudeAvailability } from "@/lib/agent/types";

/** Reports whether `claude` is on `PATH` and which version answers. */
export async function claudeAvailability(): Promise<ClaudeAvailability> {
  return { available: false, version: null, reason: "the agent runner is not built yet" };
}

/** Runs one headless Claude Code session. */
export const claudeRunner: AgentRunner = async () => {
  throw new Error("the agent runner is not built yet");
};
