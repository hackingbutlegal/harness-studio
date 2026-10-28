import type { ComponentName } from "@/lib/components/registry";

/** What each component gives the target, in one plain sentence. */
export const GIVES: Readonly<Record<ComponentName, string>> = {
  "local-validation":
    "Proves the app starts and answers on this machine before an agent relies on it.",
  "external-integrations":
    "Checks what the repo's remote service says, which the local checkout cannot tell.",
  "operational-interfaces": "Gives the agent named commands to test, lint, build and read logs.",
  "context-management": "Cuts long command output down so the agent sees the lines that matter.",
  "deterministic-tools": "Runs fixed tools, such as a code scanner, instead of asking the model.",
  memory: "Keeps notes the agent reads at the start of each session.",
  hooks: "Runs your own scripts at set points in the agent's work, such as before a command.",
  telemetry: "Records what the agent did in a log you can read afterwards.",
  skills: "Adds task guides the agent loads only when a task calls for them.",
  "model-routing": "Sends each kind of task to the cheapest model that can do it.",
  "security-boundaries": "Blocks risky commands and file edits before the agent can run them.",
};
