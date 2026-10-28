import type { ContextManagementConfig } from "@/lib/components/context-management/config";
import type { Decision } from "@/lib/components/types";
import type { TargetConfig } from "@/lib/config/target-config";
import { allDefault } from "@/lib/components/proposal";
import type { Proposal } from "@/lib/components/types";

/** The decisions behind a context filter, in the order to make them. */
export function decisions(): readonly Decision[] {
  return [
    {
      question: "Which command floods the context with output?",
      why:
        "A filter earns its place only against a command whose raw output is too large or too " +
        "noisy to read, such as a full log or a dependency tree.",
    },
    {
      question: "What is the one question that output should answer?",
      why: "The filter keeps the answer and cuts the rest. Without the question there is no 'rest'.",
    },
    {
      question: "jq or grep?",
      why: "jq for JSON output, grep for text. The filter is run without a shell either way.",
      options: ["jq", "grep"],
    },
    {
      question: "What makes the filtered output 'contains the answer'?",
      why:
        "A required substring or a jq test turns a subjective judgement into a deterministic " +
        "check: smaller, and the predicate holds.",
      options: ["contains", "jq"],
    },
  ];
}

const GIT_FILTERS: ContextManagementConfig = {
  filters: [
    {
      name: "changed-files",
      question: "Which branch is checked out and which tracked files changed?",
      command: "git status --porcelain --branch",
      filter: { kind: "grep", pattern: "^## |^.[MADR]" },
      predicate: { kind: "contains", text: "## " },
    },
    {
      name: "recent-commits",
      question: "What were the last 20 commits?",
      command: "git log --oneline -20",
      filter: { kind: "grep", pattern: "." },
      predicate: { kind: "contains", text: " " },
    },
  ],
};

const COMPOSE_FILTERS: ContextManagementConfig = {
  filters: [
    {
      name: "container-state",
      question: "Which containers are not running?",
      command: "docker compose ps --format json",
      filter: { kind: "jq", expr: 'select(.State != "running") | {Name, State, Health}' },
      predicate: { kind: "jq", test: 'type == "object" and has("Name")' },
    },
    {
      name: "errors",
      question: "Which errors did the app log?",
      command: "docker compose logs --no-color --tail 500",
      filter: { kind: "grep", pattern: "ERROR|Exception" },
      predicate: { kind: "contains", text: "ERROR" },
    },
  ],
};

/**
 * Example filters. With the `compose` adapter: a JSON status cut to one field and an error
 * grep over a log. Otherwise there are no containers to read, so the filters run git, which
 * every repo has.
 */
function defaultSettings(cfg: TargetConfig): ContextManagementConfig {
  return cfg.orchestration.adapter === "compose" ? COMPOSE_FILTERS : GIT_FILTERS;
}

/** Proposes the example settings, all from defaults. */
export function proposeSettings(cfg: TargetConfig): Proposal {
  return allDefault(defaultSettings(cfg));
}
