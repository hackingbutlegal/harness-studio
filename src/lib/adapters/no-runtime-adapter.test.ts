import { describe, expect, test } from "vitest";

import { noRuntimeAdapter } from "@/lib/adapters/no-runtime-adapter";
import { getAdapter } from "@/lib/adapters/registry";
import { ADAPTER_NAMES } from "@/lib/adapters/types";
import { composeAdapter } from "@/lib/adapters/compose-adapter";
import type { TargetConfig } from "@/lib/config/target-config";
import type { Runner } from "@/lib/evidence/git";

const cfg: TargetConfig = {
  id: "demo",
  repoPath: "/repo",
  studioPath: "/repo_studio",
  usage: "run-from-studio",
  label: "Demo",
  task: "run the demo",
  agentInstructionFile: "CLAUDE.md",
  hooksFile: ".claude/settings.json",
  orchestration: { adapter: "no-runtime", handle: {} },
  readiness: [
    { kind: "reach", run: { command: "check-reach --fast" } },
    { kind: "tool", run: { command: "check-tool" } },
  ],
  commandAllowlist: [],
  containerEngine: "docker",
};

const nullRunner: Runner = async () => {
  throw new Error("no command may run");
};

function recordingRunner(calls: string[][], code = 0): Runner {
  return async (cmd, args) => {
    calls.push([cmd, ...args]);
    return { code, stdout: `${cmd} said hi`, stderr: "" };
  };
}

describe("noRuntimeAdapter", () => {
  test("no-runtime start is a no-op and status still probes", async () => {
    expect((await noRuntimeAdapter.start(cfg, "r", nullRunner)).runId).toBe("r");
  });

  test("start returns the run label without running anything", async () => {
    expect(await noRuntimeAdapter.start(cfg, "RUN1", nullRunner)).toEqual({
      runId: "RUN1",
      label: "io.harness-studio.run=RUN1",
    });
  });

  test("start rejects a non-slug runId", async () => {
    await expect(noRuntimeAdapter.start(cfg, "../x", nullRunner)).rejects.toThrow(/runId/);
  });

  test("stop runs nothing", async () => {
    await expect(noRuntimeAdapter.stop(cfg, "RUN1", nullRunner)).resolves.toBeUndefined();
  });

  test("status runs only the reach probe and reports its result", async () => {
    const calls: string[][] = [];
    expect(await noRuntimeAdapter.status(cfg, recordingRunner(calls))).toEqual({
      running: true,
      detail: "check-reach said hi",
    });
    expect(calls).toEqual([["check-reach", "--fast"]]);
  });

  test("status reports not running when the reach probe fails", async () => {
    const result = await noRuntimeAdapter.status(cfg, recordingRunner([], 7));
    expect(result.running).toBe(false);
  });

  test("status without a reach probe runs nothing", async () => {
    const noReach = { ...cfg, readiness: cfg.readiness.filter((p) => p.kind !== "reach") };
    expect(await noRuntimeAdapter.status(noReach, nullRunner)).toEqual({
      running: false,
      detail: "no reach probe configured",
    });
  });

  test("readiness runs every probe", async () => {
    const calls: string[][] = [];
    const results = await noRuntimeAdapter.readiness(cfg, recordingRunner(calls));
    expect(results.map((r) => [r.kind, r.ok])).toEqual([
      ["reach", true],
      ["tool", true],
    ]);
    expect(calls).toHaveLength(2);
  });
});

describe("getAdapter", () => {
  test("returns the adapter for each known name", () => {
    expect(getAdapter("compose")).toBe(composeAdapter);
    expect(getAdapter("no-runtime")).toBe(noRuntimeAdapter);
    expect(ADAPTER_NAMES).toEqual(["compose", "no-runtime"]);
  });

  test.each(["kubernetes", "toString", ""])("throws naming unknown adapter %j", (name) => {
    expect(() => getAdapter(name)).toThrow(`unknown adapter "${name}"`);
  });
});
