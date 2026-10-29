import { describe, expect, test } from "vitest";
import { ZodError } from "zod";

import {
  executionFieldsHash,
  parseTargetConfig,
  type TargetConfig,
} from "@/lib/config/target-config";

function baseCfg(): TargetConfig {
  return {
    id: "t",
    repoPath: "/r",
    studioPath: "/r_studio",
    usage: "run-from-studio",
    label: "Target",
    task: "Do the thing",
    agentInstructionFile: "CLAUDE.md",
    hooksFile: ".claude/settings.json",
    orchestration: { adapter: "compose", handle: { file: "compose.yml", project: "p" } },
    readiness: [{ kind: "reach", run: { command: "true" } }],
    commandAllowlist: ["pnpm test"],
    containerEngine: "docker",
  };
}

function failingPath(raw: unknown): PropertyKey[] | undefined {
  try {
    parseTargetConfig(raw);
  } catch (error) {
    if (error instanceof ZodError) return error.issues[0]?.path;
    throw error;
  }
  return undefined;
}

function withReadinessCommand(cfg: TargetConfig, command: string): TargetConfig {
  return { ...cfg, readiness: [{ kind: "reach", run: { command } }] };
}

describe("parseTargetConfig", () => {
  test("accepts a valid config", () => {
    expect(parseTargetConfig(baseCfg())).toEqual(baseCfg());
  });

  test("accepts a url-form readiness probe", () => {
    const cfg = {
      ...baseCfg(),
      readiness: [
        {
          kind: "normal-operation",
          run: { url: "http://localhost:1/health", identityField: "name", identityEquals: "app" },
        },
      ],
    };
    expect(parseTargetConfig(cfg).readiness).toHaveLength(1);
  });

  test("rejects a relative repoPath", () => {
    expect(failingPath({ ...baseCfg(), repoPath: "repo" })).toEqual(["repoPath"]);
    expect(failingPath({ ...baseCfg(), repoPath: "./r" })).toEqual(["repoPath"]);
  });

  test("rejects an adapter that is not registered", () => {
    const cfg = { ...baseCfg(), orchestration: { adapter: "k8s", handle: {} } };
    expect(failingPath(cfg)).toEqual(["orchestration", "adapter"]);
  });

  test.each(["agentInstructionFile", "hooksFile"])("rejects an empty %s", (field) => {
    expect(failingPath({ ...baseCfg(), [field]: "" })).toEqual([field]);
  });

  test("accepts a url probe with method, body and expected status", () => {
    const run = {
      url: "http://127.0.0.1:1/api/session",
      method: "POST",
      body: "username=bad",
      expectStatus: 400,
      identityField: "error",
      identityEquals: "bad_credentials",
    };
    const cfg = { ...baseCfg(), readiness: [{ kind: "normal-operation", run }] };
    expect(parseTargetConfig(cfg).readiness[0]?.run).toEqual(run);
  });

  test.each([true, false])("accepts a url probe with insecureTls %s", (insecureTls) => {
    const run = {
      url: "https://localhost:1/",
      identityField: "a",
      identityEquals: "b",
      insecureTls,
    };
    const cfg = { ...baseCfg(), readiness: [{ kind: "reach", run }] };
    expect(parseTargetConfig(cfg).readiness[0]?.run).toEqual(run);
  });

  test.each([
    ["an unknown method", { method: "PUT" }],
    ["a non-boolean insecureTls", { insecureTls: "yes" }],
    ["a body without POST", { body: "x" }],
    ["a non-integer status", { expectStatus: 4.5 }],
    ["an out-of-range status", { expectStatus: 99 }],
  ])("rejects a url probe with %s", (_label, extra) => {
    const run = { url: "http://localhost:1/", identityField: "a", identityEquals: "b", ...extra };
    expect(failingPath({ ...baseCfg(), readiness: [{ kind: "reach", run }] })?.[0]).toBe(
      "readiness",
    );
  });

  test("rejects a config missing readiness", () => {
    expect(() => parseTargetConfig({ id: "t", repoPath: "/r" })).toThrow(/readiness/);
  });

  test("rejects a probe with neither command nor url form", () => {
    const cfg = { ...baseCfg(), readiness: [{ kind: "tool", run: {} }] };
    expect(() => parseTargetConfig(cfg)).toThrow(/readiness/);
  });

  test("rejects an unknown container engine", () => {
    expect(() => parseTargetConfig({ ...baseCfg(), containerEngine: "lxc" })).toThrow(
      /containerEngine/,
    );
  });

  test("rejects empty required strings", () => {
    expect(failingPath({ ...baseCfg(), id: "" })).toEqual(["id"]);
    expect(failingPath({ ...baseCfg(), task: "" })).toEqual(["task"]);
  });

  test.each(["..", "../../x", "a/b", "/abs", "-lead", "a".repeat(65)])(
    "rejects non-slug id %j",
    (id) => {
      expect(failingPath({ ...baseCfg(), id })).toEqual(["id"]);
    },
  );
});

describe("executionFieldsHash", () => {
  test("ignores label and task changes", () => {
    const changed = { ...baseCfg(), label: "x", task: "y" };
    expect(executionFieldsHash(baseCfg())).toBe(executionFieldsHash(changed));
  });

  test("changes when a readiness command changes", () => {
    const changed = withReadinessCommand(baseCfg(), "evil");
    expect(executionFieldsHash(baseCfg())).not.toBe(executionFieldsHash(changed));
  });

  test("changes when the allowlist or container engine changes", () => {
    const hash = executionFieldsHash(baseCfg());
    expect(executionFieldsHash({ ...baseCfg(), commandAllowlist: [] })).not.toBe(hash);
    expect(executionFieldsHash({ ...baseCfg(), containerEngine: "podman" })).not.toBe(hash);
  });

  test("changes when the adapter or a handle value changes", () => {
    const hash = executionFieldsHash(baseCfg());
    const adapter = { ...baseCfg().orchestration, adapter: "no-runtime" as const };
    expect(executionFieldsHash({ ...baseCfg(), orchestration: adapter })).not.toBe(hash);
    const handle = { adapter: "compose" as const, handle: { file: "compose.yml", project: "q" } };
    expect(executionFieldsHash({ ...baseCfg(), orchestration: handle })).not.toBe(hash);
  });

  test("ignores repoPath and agentInstructionFile changes", () => {
    const changed = { ...baseCfg(), repoPath: "/elsewhere", agentInstructionFile: "AGENTS.md" };
    expect(executionFieldsHash(changed)).toBe(executionFieldsHash(baseCfg()));
  });

  test("is independent of object key order", () => {
    const a = baseCfg();
    const b = {
      ...a,
      orchestration: { handle: { project: "p", file: "compose.yml" }, adapter: "compose" as const },
    };
    expect(executionFieldsHash(a)).toBe(executionFieldsHash(b));
  });
});
