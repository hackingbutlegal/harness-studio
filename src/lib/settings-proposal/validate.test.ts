import { describe, expect, test } from "vitest";
import { z } from "zod";

import { EXAMPLE_CONFIG as HOOKS_EXAMPLE } from "@/lib/components/hooks/config";
import type { TargetConfig } from "@/lib/config/target-config";
import { agentProposal } from "@/lib/components/proposal";
import { issuesToPointers, validateProposed } from "@/lib/settings-proposal/validate";

const CFG: TargetConfig = {
  id: "demo",
  repoPath: "/repo",
  studioPath: "/repo_studio",
  usage: "run-from-studio",
  label: "Demo",
  task: "find flaws",
  agentInstructionFile: "CLAUDE.md",
  hooksFile: ".claude/settings.local.json",
  orchestration: { adapter: "no-runtime", handle: {} },
  readiness: [],
  commandAllowlist: [],
  containerEngine: "docker",
};

const io = { cfg: CFG, exists: async () => true };

describe("issuesToPointers", () => {
  test("joins paths as JSON pointers and keeps the first message per pointer", () => {
    const schema = z.object({ commands: z.array(z.object({ command: z.string().min(1) })) });
    const parsed = schema.safeParse({ commands: [{ command: "" }, { command: 1 }] });
    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    expect(issuesToPointers(parsed.error.issues)).toEqual([
      { pointer: "/commands/0/command", message: expect.stringContaining("") },
      { pointer: "/commands/1/command", message: expect.stringContaining("") },
    ]);
  });

  test("escapes slashes and tildes in keys", () => {
    const schema = z.object({ "a/b": z.string(), "c~d": z.string() });
    const parsed = schema.safeParse({});
    if (parsed.success) throw new Error("expected issues");
    expect(issuesToPointers(parsed.error.issues).map((i) => i.pointer)).toEqual(["/a~1b", "/c~0d"]);
  });
});

describe("agentProposal", () => {
  test("tags every leaf as proposed by Claude", () => {
    const proposal = agentProposal({ a: 1, b: [{ c: "x" }] });
    expect(proposal.sources).toEqual({ "/a": "agent", "/b/0/c": "agent" });
    expect(agentProposal(undefined)).toEqual({ settings: undefined, sources: {} });
  });
});

describe("validateProposed", () => {
  test("accepts valid settings and returns the stripped value with agent sources", async () => {
    const result = await validateProposed("hooks", HOOKS_EXAMPLE, io, ["probe-matches-pattern"]);
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual({});
    expect(result.settings).toEqual(HOOKS_EXAMPLE);
    expect(result.sources["/job"]).toBe("agent");
  });

  test("reports zod failures by pointer and keeps the raw value", async () => {
    const raw = { job: "control", denyPatterns: ["("] };
    const result = await validateProposed("hooks", raw, io, ["probe-matches-pattern"]);
    expect(result.valid).toBe(false);
    expect(Object.keys(result.errors)).toEqual(["/denyPatterns/0"]);
    expect(result.settings).toBe(raw);
  });

  test("a cross-check error makes the proposal invalid; a warning does not", async () => {
    const control = { job: "control", denyPatterns: ["^git push"], probeCommand: "sudo true" };
    const result = await validateProposed("hooks", control, io, ["probe-matches-pattern"]);
    expect(result.valid).toBe(false);
    expect(result.errors["/probeCommand"]).toContain("matches none of the deny patterns");

    const ops = {
      commands: [{ name: "build", command: "pnpm build", description: "b", safe: true }],
    };
    const warned = await validateProposed("operational-interfaces", ops, io, [
      "safe-looks-mutating",
    ]);
    expect(warned.valid).toBe(true);
    expect(Object.keys(warned.warnings)).toEqual(["/commands/0/safe"]);
  });
});
