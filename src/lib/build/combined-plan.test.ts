import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { BadRequestError } from "@/lib/api/errors";
import { buildOrder, composeBuildPlan } from "@/lib/build/combined-plan";
import { getComponent } from "@/lib/components/registry";
import { EXAMPLE_CONFIG as HOOKS } from "@/lib/components/hooks/config";
import { EXAMPLE_CONFIG as TELEMETRY } from "@/lib/components/telemetry/config";
import type { TargetConfig } from "@/lib/config/target-config";
import { applyPlan } from "@/lib/generation/apply";

let repo: string;

beforeEach(async () => {
  repo = await mkdtemp(join(tmpdir(), "combined-plan-"));
});

afterEach(async () => {
  await rm(repo, { recursive: true, force: true });
});

function cfg(components: TargetConfig["components"]): TargetConfig {
  return {
    id: "demo",
    repoPath: repo,
    label: "Demo",
    task: "run the demo",
    agentInstructionFile: "CLAUDE.md",
    hooksFile: ".claude/settings.json",
    orchestration: { adapter: "no-runtime", handle: {} },
    readiness: [],
    commandAllowlist: [],
    containerEngine: "docker",
    ...(components === undefined ? {} : { components }),
  };
}

async function read(p: string): Promise<string | null> {
  try {
    return await readFile(join(repo, p), "utf8");
  } catch {
    return null;
  }
}

async function write(p: string, s: string): Promise<void> {
  await mkdir(dirname(join(repo, p)), { recursive: true });
  await writeFile(join(repo, p), s);
}

describe("buildOrder", () => {
  test("puts dependencies first and keeps registry order for ties", () => {
    const order = buildOrder();
    expect(order).toHaveLength(11);
    expect(order[0]).toBe("local-validation");
    expect(order.indexOf("hooks")).toBeLessThan(order.indexOf("telemetry"));
    expect(order.indexOf("telemetry")).toBeLessThan(order.indexOf("model-routing"));
    expect(order.indexOf("hooks")).toBeLessThan(order.indexOf("security-boundaries"));
  });
});

describe("composeBuildPlan", () => {
  const both = { hooks: HOOKS, telemetry: TELEMETRY };

  test("stacks two components' blocks in one CLAUDE.md change", async () => {
    const plan = await composeBuildPlan(["telemetry", "hooks"], cfg(both), read);
    const claude = plan.changes.filter((c) => c.path === "CLAUDE.md");
    expect(claude).toHaveLength(1);
    expect(claude[0]?.before).toBeNull();
    expect(claude[0]?.after).toContain("harness-studio:hooks");
    expect(claude[0]?.after).toContain("harness-studio:telemetry");
    expect(plan.components.map((c) => c.component)).toEqual(["hooks", "telemetry"]);
    expect(plan.components[0]?.paths).toContain("CLAUDE.md");
    expect(plan.components[1]?.paths).toContain("CLAUDE.md");
  });

  test("keeps the on-disk content as before for a shared file", async () => {
    await write("CLAUDE.md", "# Existing\n");
    const plan = await composeBuildPlan(["hooks", "telemetry"], cfg(both), read);
    expect(plan.changes.find((c) => c.path === "CLAUDE.md")?.before).toBe("# Existing\n");
  });

  test("refuses a requested component without saved settings, naming it", async () => {
    const config = cfg({ telemetry: TELEMETRY });
    const error = await composeBuildPlan(["hooks", "telemetry"], config, read).catch((e) => e);
    expect(error).toBeInstanceOf(BadRequestError);
    expect(String(error.message)).toContain("hooks");
    await expect(composeBuildPlan(["telemetry"], config, read)).resolves.toMatchObject({
      components: [{ component: "telemetry" }],
    });
  });

  test("applying the plan leaves nothing missing for either component", async () => {
    const config = cfg(both);
    const plan = await composeBuildPlan(["hooks", "telemetry"], config, read);
    const result = await applyPlan(plan, read, write);
    expect(result).toMatchObject({ applied: expect.any(Array) });
    for (const name of ["hooks", "telemetry"] as const) {
      expect(await getComponent(name).missing({ cfg: config, readFile: read })).toEqual([]);
    }
  });
});
