import { describe, expect, test } from "vitest";

import type { Adapter, ProbeResult } from "@/lib/adapters/types";
import { localValidation } from "@/lib/components/local-validation";
import { getComponent } from "@/lib/components/registry";
import type { EvalCtx, GenCtx } from "@/lib/components/types";
import type { TargetConfig } from "@/lib/config/target-config";
import type { Runner } from "@/lib/evidence/git";

const SHA = "0123456789abcdef0123456789abcdef01234567";

const baseCfg: TargetConfig = {
  id: "demo",
  repoPath: "/repo",
  label: "Demo",
  task: "run the demo",
  agentInstructionFile: "CLAUDE.md",
  hooksFile: ".claude/settings.json",
  orchestration: { adapter: "compose", handle: { file: "compose.yml", project: "demo" } },
  readiness: [
    { kind: "reach", run: { command: "curl -sf http://localhost:8080/" } },
    { kind: "tool", run: { command: "psql --version" } },
    {
      kind: "normal-operation",
      run: { url: "http://localhost:8080/api/items", identityField: "app", identityEquals: "demo" },
    },
  ],
  commandAllowlist: ["curl", "psql"],
  containerEngine: "docker",
};

function genCtx(files: Record<string, string>, cfg: TargetConfig = baseCfg): GenCtx {
  return { cfg, readFile: async (p) => files[p] ?? null };
}

function genCtxWithInstruction(content: string): GenCtx {
  return genCtx({ "CLAUDE.md": content });
}

function scriptedAdapter(probes: ProbeResult[]): Adapter {
  return {
    start: async () => ({ runId: "r1", label: "io.harness-studio.run=r1" }),
    stop: async () => undefined,
    status: async () => ({ running: true, detail: "" }),
    readiness: async () => probes,
  };
}

const shaRunner: Runner = async (cmd, args) => {
  if (cmd === "git" && args.includes("rev-parse")) {
    return { code: 0, stdout: `${SHA}\n`, stderr: "" };
  }
  return { code: 1, stdout: "", stderr: `unexpected command ${cmd}` };
};

function evalCtx(probes: ProbeResult[]): EvalCtx {
  return { cfg: baseCfg, adapter: scriptedAdapter(probes), run: shaRunner };
}

function evalCtxFalse200(): EvalCtx {
  return evalCtx([
    { kind: "reach", ok: true, output: "HTTP 200" },
    { kind: "tool", ok: true, output: "psql 16.2" },
    { kind: "normal-operation", ok: false, output: "500: db connection refused" },
  ]);
}

function changeFor(changes: { path: string; after: string }[], path: string): string {
  const change = changes.find((c) => c.path === path);
  if (change === undefined) {
    throw new Error(`no change planned for ${path}`);
  }
  return change.after;
}

describe("localValidation.plan", () => {
  test("local-validation plan merges a marker block into the instruction file idempotently", async () => {
    const p1 = await localValidation.plan(genCtxWithInstruction("# C\n"));
    const after = p1.changes[0]?.after ?? "";
    const p2 = await localValidation.plan(genCtxWithInstruction(after));
    expect(p2.changes[0]?.after).toBe(after);
    expect(after.startsWith("# C\n")).toBe(true);
    expect(after).toContain("<!-- harness-studio:local-validation -->");
  });

  test("proposes the instruction file, the three scripts, then the setup record", async () => {
    const plan = await localValidation.plan(genCtx({}));
    expect(plan.changes.map((c) => c.path)).toEqual([
      "CLAUDE.md",
      "scripts/lab-up.sh",
      "scripts/readiness.sh",
      "scripts/stop.sh",
      ".work/setup-record.md",
    ]);
    expect(plan.changes.every((c) => c.before === null)).toBe(true);
  });

  test("does not propose the setup record when one already exists", async () => {
    const plan = await localValidation.plan(genCtx({ ".work/setup-record.md": "# mine\n" }));
    expect(plan.changes.map((c) => c.path)).not.toContain(".work/setup-record.md");
  });

  test("the initial setup record carries the four evidence sections", async () => {
    const plan = await localValidation.plan(genCtx({}));
    const record = changeFor(plan.changes, ".work/setup-record.md");
    expect(record).toContain("# local-validation");
    expect(record).toContain("target_revision: (not yet evaluated)");
    for (const heading of ["## Observed", "## Interpreted", "## Open questions", "## Limit"]) {
      expect(record).toContain(heading);
    }
  });

  test("re-planning on the applied contents is a no-op for every change", async () => {
    const first = await localValidation.plan(genCtx({ "CLAUDE.md": "# C\n" }));
    const applied = Object.fromEntries(first.changes.map((c) => [c.path, c.after]));
    const second = await localValidation.plan(genCtx(applied));
    expect(second.changes.length).toBeGreaterThan(0);
    for (const change of second.changes) {
      expect(change.before).toBe(change.after);
    }
  });

  test("the instruction section covers boundary, readiness and stop conditions", async () => {
    const plan = await localValidation.plan(genCtx({}));
    const body = changeFor(plan.changes, "CLAUDE.md");
    for (const heading of [
      "Runtime",
      "Tools",
      "Expected readiness result",
      "Boundary",
      "Credentials",
      "Owned resources",
      "Stop conditions",
    ]) {
      expect(body).toContain(`### ${heading}`);
    }
    expect(body).toContain("io.harness-studio.run=");
    expect(body).toMatch(/blocked/);
  });
});

describe("localValidation.plan scripts", () => {
  test("scripts are strict bash and single-quote the compose file", async () => {
    const plan = await localValidation.plan(genCtx({}));
    for (const path of ["scripts/lab-up.sh", "scripts/readiness.sh", "scripts/stop.sh"]) {
      const script = changeFor(plan.changes, path);
      expect(script.startsWith("#!/usr/bin/env bash\n")).toBe(true);
      expect(script).toContain("set -euo pipefail");
    }
    expect(changeFor(plan.changes, "scripts/lab-up.sh")).toContain(
      "'docker' compose -p 'demo' -f 'compose.yml' up -d",
    );
    expect(changeFor(plan.changes, "scripts/stop.sh")).toContain(
      "'docker' compose -p 'demo' -f 'compose.yml' stop",
    );
  });

  test("a config value containing a single quote is shell-quoted safely", async () => {
    const cfg: TargetConfig = {
      ...baseCfg,
      orchestration: { adapter: "compose", handle: { file: "it's.yml", project: "demo" } },
      readiness: [{ kind: "tool", run: { command: "echo 'hi'; rm -rf /" } }],
    };
    const plan = await localValidation.plan(genCtx({}, cfg));
    expect(changeFor(plan.changes, "scripts/lab-up.sh")).toContain("-f 'it'\\''s.yml'");
    expect(changeFor(plan.changes, "scripts/readiness.sh")).toContain(
      "bash -c 'echo '\\''hi'\\''; rm -rf /'",
    );
  });

  test("no-runtime scripts exit cleanly without a managed runtime", async () => {
    const cfg: TargetConfig = {
      ...baseCfg,
      orchestration: { adapter: "no-runtime", handle: {} },
    };
    const plan = await localValidation.plan(genCtx({}, cfg));
    for (const path of ["scripts/lab-up.sh", "scripts/stop.sh"]) {
      const script = changeFor(plan.changes, path);
      expect(script).toContain("no managed runtime");
      expect(script).not.toContain("compose");
    }
  });

  test("refuses a config value that contains a harness-studio marker", async () => {
    const cfg: TargetConfig = { ...baseCfg, commandAllowlist: ["<!-- harness-studio:x -->"] };
    await expect(localValidation.plan(genCtx({}, cfg))).rejects.toThrow(/harness-studio/);
    const closing: TargetConfig = { ...baseCfg, repoPath: "/repo <!-- /harness-studio:x -->" };
    await expect(localValidation.plan(genCtx({}, closing))).rejects.toThrow(/local-validation/);
  });
});

describe("localValidation.evaluate", () => {
  test("evaluate on a 200-while-db-down target yields a blocked ResultRecord with a blocker in observed", async () => {
    const r = await localValidation.evaluate(evalCtxFalse200());
    expect(r.state).toBe("blocked");
    expect(r.observed.join(" ")).toMatch(/normal operation|db|dependency/i);
    expect(r.observed).toContain("normal-operation probe FAILED: 500: db connection refused");
    expect(r.gap).toBe("500: db connection refused");
    expect(r.openQuestions.join(" ")).toMatch(/dependency/);
  });

  test("evaluate is established when all three probes pass", async () => {
    const r = await localValidation.evaluate(
      evalCtx([
        { kind: "reach", ok: true, output: "200" },
        { kind: "tool", ok: true, output: "psql 16.2" },
        { kind: "normal-operation", ok: true, output: '{"app":"demo"}' },
      ]),
    );
    expect(r.state).toBe("established");
    expect(r.gap).toBeNull();
    expect(r.component).toBe("local-validation");
    expect(r.evidencePaths).toEqual([]);
    expect(r.limit).toMatch(/run time/);
  });

  test("evaluate carries the target revision from the runner", async () => {
    const r = await localValidation.evaluate(evalCtxFalse200());
    expect(r.targetRevision).toBe(SHA);
  });

  test("evaluate names the missing kind when not-established", async () => {
    const r = await localValidation.evaluate(evalCtx([{ kind: "reach", ok: true, output: "" }]));
    expect(r.state).toBe("not-established");
    expect(r.interpreted.join(" ")).toMatch(/tool/);
    expect(r.interpreted.join(" ")).toMatch(/normal-operation/);
  });

  test("evaluate truncates long probe output to 500 characters", async () => {
    const long = "x".repeat(800);
    const r = await localValidation.evaluate(evalCtx([{ kind: "reach", ok: false, output: long }]));
    expect(r.observed[0]).toBe(`reach probe FAILED: ${"x".repeat(500)}`);
    expect(r.gap).toBe("x".repeat(500));
  });
});

describe("getComponent", () => {
  test("returns local-validation by name", () => {
    expect(getComponent("local-validation")).toBe(localValidation);
  });

  test("throws naming an unknown component", () => {
    expect(() => getComponent("nope")).toThrow(/"nope"/);
  });
});
