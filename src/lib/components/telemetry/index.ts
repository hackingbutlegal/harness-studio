import { evaluate } from "@/lib/components/telemetry/evaluate";
import { missingParts } from "@/lib/components/telemetry/generate";
import { decisions, proposeSettings } from "@/lib/components/telemetry/guide";
import { propose } from "@/lib/components/telemetry/propose";
import { plan } from "@/lib/components/telemetry/plan";
import { NAME } from "@/lib/components/telemetry/settings";
import type { Component } from "@/lib/components/types";

function describe(): string {
  return (
    "Telemetry is what the harness records about the agent's activity, written by hooks at " +
    "the point where each event occurs rather than by the agent's own account. It generates " +
    "an append-only ledger writer run by one hook per event, a decision script the agent " +
    "calls when it chooses between approaches, a schema file that holds the six retention " +
    "answers, and instructions that say what is recorded, that the ledger stays out of the " +
    "context window, and that it is sensitive. Header values, bearer tokens, passwords and " +
    "configured patterns are masked before a line is written. The live check first pipes a " +
    "crafted payload through the writer and confirms the secrets are gone. Then it runs the " +
    "agent through two Bash calls under exactly the generated hooks and confirms every tool " +
    "call has a ledger line, Pre and Post counts match, and a run summary names the model. " +
    "It shows that these hooks record those events, not that every event worth keeping is " +
    "recorded or that a secret in an unusual shape is masked."
  );
}

/** The Telemetry component: a redacting hook ledger, a decision script and its live check. */
export const telemetry: Component = {
  name: NAME,
  title: "Telemetry",
  dependsOn: ["hooks"],
  evidenceFile: `.work/evidence/${NAME}.md`,
  describe,
  missing: missingParts,
  plan,
  evaluate,
  decisions,
  proposeSettings,
  propose,
};
