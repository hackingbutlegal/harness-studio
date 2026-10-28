import { EXAMPLE_CONFIG, type TelemetryConfig } from "@/lib/components/telemetry/config";
import type { Decision } from "@/lib/components/types";
import { allDefault } from "@/lib/components/proposal";
import type { Proposal } from "@/lib/components/types";

/** The decisions behind a telemetry ledger, in the order to make them. */
export function decisions(): readonly Decision[] {
  return [
    {
      question: "What is worth preserving?",
      why: "The ledger grows with every tool call. Keep what lets a later reader reconstruct a run.",
    },
    {
      question: "At what level of detail?",
      why: "Commands and short excerpts answer most questions; full output belongs in the stream.",
    },
    {
      question: "How long does it remain valid?",
      why: "A ledger describes one target revision. Say when a new reading starts.",
    },
    {
      question: "Who needs to know about it?",
      why: "Telemetry sits outside the agent, for the person improving the harness.",
    },
    {
      question: "When should it enter the context window?",
      why: "High-volume events should almost never be loaded; name the occasion when they are.",
    },
    {
      question: "When, if ever, should it be revised?",
      why: "An append-only ledger is rotated, not edited. Say what triggers a rotation.",
    },
    {
      question: "Which hook events does the ledger record?",
      why: "Each event is a line per occurrence. Fewer events mean a smaller, quieter ledger.",
      default: "SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, Stop, SessionEnd",
    },
    {
      question: "Which extra patterns count as secrets?",
      why:
        "Built-in rules mask Authorization and Cookie values, Bearer tokens and password= " +
        "values. Add patterns for your own token shapes.",
      default: "none",
    },
  ];
}

/** A complete example entry. */
function defaultSettings(): TelemetryConfig {
  return EXAMPLE_CONFIG;
}

/** Proposes the example settings, all from defaults. */
export function proposeSettings(): Proposal {
  return allDefault(defaultSettings());
}
