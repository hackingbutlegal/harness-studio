import { describe, expect, it } from "vitest";

import {
  APP_TASK_TYPES,
  bandFor,
  createAgentHost,
  DEFAULT_POLICY,
  modelFor,
  modelRank,
  policyFromConfig,
  PolicyRefusal,
  withinBand,
  type ModelPolicy,
} from "@/lib/agent/policy";
import type {
  AgentRunRequest,
  AgentRunResult,
  AgentRunner,
  PluginEvalRequest,
  PluginEvalRunner,
} from "@/lib/agent/types";
import type { TargetConfig } from "@/lib/config/target-config";

const CFG: TargetConfig = {
  id: "demo",
  repoPath: "/repo",
  studioPath: "/repo_studio",
  usage: "run-from-studio",
  label: "Demo",
  task: "run the demo",
  agentInstructionFile: "CLAUDE.md",
  hooksFile: ".claude/settings.json",
  orchestration: { adapter: "compose", handle: { file: "compose.yml", project: "demo" } },
  readiness: [],
  commandAllowlist: [],
  containerEngine: "docker",
};

const ROUTED: TargetConfig = {
  ...CFG,
  components: {
    "model-routing": {
      default: { floor: "sonnet", ceiling: "opus" },
      tasks: [
        {
          type: "harness-check",
          description: "Checks, routed up on purpose",
          patterns: ["check"],
          floor: "sonnet",
          ceiling: "sonnet",
        },
        {
          type: "triage",
          description: "Log triage",
          patterns: ["triage"],
          floor: "haiku",
          ceiling: "sonnet",
        },
      ],
    },
  },
};

describe("bands", () => {
  it("orders aliases by cost", () => {
    expect(["haiku", "sonnet", "opus", "fable"].map((m) => modelRank(m as "haiku"))).toEqual([
      0, 1, 2, 3,
    ]);
  });

  it("includes both ends of a band and excludes the outside", () => {
    const band = { floor: "sonnet", ceiling: "opus" } as const;
    expect(withinBand("sonnet", band)).toBe(true);
    expect(withinBand("opus", band)).toBe(true);
    expect(withinBand("haiku", band)).toBe(false);
    expect(withinBand("fable", band)).toBe(false);
  });

  it("finds a route's band, else the default", () => {
    expect(bandFor(DEFAULT_POLICY, "exploit-reasoning")).toEqual({
      floor: "sonnet",
      ceiling: "opus",
    });
    expect(bandFor(DEFAULT_POLICY, "unheard-of")).toEqual(DEFAULT_POLICY.default);
  });

  it("picks the floor, the cheapest acceptable model", () => {
    expect(modelFor(DEFAULT_POLICY, "harness-check")).toBe("haiku");
    expect(modelFor(DEFAULT_POLICY, "disclosure-draft")).toBe("sonnet");
  });

  it("routes settings proposals to sonnet at least, opus at most", () => {
    expect(bandFor(DEFAULT_POLICY, APP_TASK_TYPES.settingsProposal)).toEqual({
      floor: "sonnet",
      ceiling: "opus",
    });
    expect(modelFor(DEFAULT_POLICY, APP_TASK_TYPES.settingsProposal)).toBe("sonnet");
  });
});

describe("policyFromConfig", () => {
  it("is the default policy without Model Routing settings", () => {
    expect(policyFromConfig(CFG)).toBe(DEFAULT_POLICY);
  });

  it("keeps the target's routes and adds only the missing app task types", () => {
    const policy = policyFromConfig(ROUTED);
    expect(policy.default).toEqual({ floor: "sonnet", ceiling: "opus" });
    expect(policy.tasks.map((task) => task.type)).toEqual([
      "harness-check",
      "triage",
      APP_TASK_TYPES.baselineSurvey,
      APP_TASK_TYPES.settingsProposal,
    ]);
    expect(bandFor(policy, APP_TASK_TYPES.settingsProposal)).toEqual({
      floor: "sonnet",
      ceiling: "opus",
    });
    expect(bandFor(policy, "harness-check")).toEqual({ floor: "sonnet", ceiling: "sonnet" });
    expect(policy.tasks.some((task) => task.type === "exploit-reasoning")).toBe(false);
  });
});

function recordingRunner(calls: AgentRunRequest[]): AgentRunner {
  return async (req) => {
    calls.push(req);
    return { outcome: "success" } as AgentRunResult;
  };
}

function recordingEval(calls: PluginEvalRequest[]): PluginEvalRunner {
  return async (req) => {
    calls.push(req);
    return { argv: [], exitCode: 0, stderr: "", timedOut: false };
  };
}

function req(model: AgentRunRequest["model"], taskType: string): AgentRunRequest {
  return {
    purpose: "policy-test",
    taskType,
    cwd: "/repo",
    workDir: "/repo/.work",
    prompt: "Reply ok.",
    model,
    maxBudgetUsd: 0.1,
    tools: [],
    permissionMode: "dontAsk",
  };
}

function evalReq(model: PluginEvalRequest["model"], taskType: string): PluginEvalRequest {
  return {
    taskType,
    pluginDir: "/repo_studio/.work/skills-eval/plugin",
    resultPath: "/repo_studio/.work/skills-eval/result.json",
    cwd: "/repo_studio/.work/skills-eval",
    runs: 1,
    maxCostUsd: 0.5,
    model,
    timeoutMs: 60_000,
  };
}

describe("createAgentHost", () => {
  const policy: ModelPolicy = policyFromConfig(ROUTED);

  it("passes a request inside its band through to the runner", async () => {
    const calls: AgentRunRequest[] = [];
    const host = createAgentHost(
      recordingRunner(calls),
      async () => ({
        available: true,
        version: "2.1.312",
        reason: null,
      }),
      policy,
      recordingEval([]),
    );
    expect(host.modelFor("triage")).toBe("haiku");
    await host.run(req("sonnet", "triage"));
    expect(calls.map((c) => c.model)).toEqual(["sonnet"]);
    expect((await host.availability()).version).toBe("2.1.312");
  });

  it("refuses a model above the ceiling or below the floor without running", async () => {
    const calls: AgentRunRequest[] = [];
    const host = createAgentHost(
      recordingRunner(calls),
      async () => ({
        available: true,
        version: "x",
        reason: null,
      }),
      policy,
      recordingEval([]),
    );
    await expect(async () => host.run(req("opus", "triage"))).rejects.toThrow(PolicyRefusal);
    await expect(async () => host.run(req("haiku", "harness-check"))).rejects.toThrow(
      "model haiku is outside the band for task type harness-check (floor sonnet, ceiling sonnet)",
    );
    await expect(async () => host.run(req("haiku", "unrouted"))).rejects.toThrow(
      "floor sonnet, ceiling opus",
    );
    expect(calls).toHaveLength(0);
  });

  it("governs a plugin eval by the same band as a run", async () => {
    const evals: PluginEvalRequest[] = [];
    const host = createAgentHost(
      recordingRunner([]),
      async () => ({ available: true, version: "x", reason: null }),
      policy,
      recordingEval(evals),
    );
    await host.pluginEval(evalReq("sonnet", "harness-check"));
    await expect(async () => host.pluginEval(evalReq("haiku", "harness-check"))).rejects.toThrow(
      PolicyRefusal,
    );
    await expect(async () => host.pluginEval(evalReq("opus", "triage"))).rejects.toThrow(
      "model opus is outside the band for task type triage (floor haiku, ceiling sonnet)",
    );
    await expect(async () => host.pluginEval(evalReq("haiku", "unrouted"))).rejects.toThrow(
      "floor sonnet, ceiling opus",
    );
    expect(evals.map((e) => [e.model, e.taskType])).toEqual([["sonnet", "harness-check"]]);
  });
});
