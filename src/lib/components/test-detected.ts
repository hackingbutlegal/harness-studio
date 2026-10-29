import type { DetectedFacts, TargetConfig } from "@/lib/config/target-config";

/** Detected facts for proposal tests; override only what a test cares about. */
export function factsWith(overrides: Partial<DetectedFacts> = {}): DetectedFacts {
  return {
    packageScripts: {},
    packageManager: "none",
    languages: [],
    languageDirs: {},
    runMethod: "no-runtime",
    instructionFile: { path: "CLAUDE.md", existed: false },
    tools: { semgrep: false, just: false },
    originRemote: null,
    detectedAt: "2026-10-28T00:00:00.000Z",
    ...overrides,
  };
}

/** A minimal target for proposal tests. */
export function targetWith(
  overrides: Partial<TargetConfig> & { adapter?: "compose" | "no-runtime" } = {},
): TargetConfig {
  const { adapter = "no-runtime", ...rest } = overrides;
  return {
    id: "t",
    repoPath: "/nonexistent-repo",
    studioPath: "/nonexistent-repo_studio",
    usage: "run-from-studio",
    label: "t",
    task: "map the auth flow",
    agentInstructionFile: "CLAUDE.md",
    hooksFile: ".claude/settings.json",
    orchestration: { adapter, handle: {} },
    readiness: [],
    commandAllowlist: [],
    containerEngine: "docker",
    ...rest,
  };
}
