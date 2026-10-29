import { describe, expect, test } from "vitest";

import type { TargetConfig } from "@/lib/config/target-config";
import { runCrossChecks, scriptOf, type CheckIo } from "@/lib/settings-proposal/cross-checks";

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
  detected: {
    packageScripts: { test: "vitest run", lint: "oxlint ." },
    packageManager: "pnpm",
    languages: ["ts"],
    languageDirs: { ts: "src" },
    runMethod: "no-runtime",
    instructionFile: { path: "CLAUDE.md", existed: true },
    tools: { semgrep: false, just: false },
    originRemote: null,
    detectedAt: "2026-10-28T00:00:00Z",
  },
};

function ioWith(existing: string[]): CheckIo {
  return { cfg: CFG, exists: async (rel) => existing.includes(rel) };
}

describe("scriptOf", () => {
  test("names the script a package manager command runs", () => {
    expect(scriptOf("pnpm test")).toBe("test");
    expect(scriptOf("npm run lint")).toBe("lint");
    expect(scriptOf("npm test")).toBe("test");
    expect(scriptOf("yarn typecheck")).toBe("typecheck");
  });

  test("ignores commands that do not run a script", () => {
    expect(scriptOf("node --version")).toBeUndefined();
    expect(scriptOf("pnpm --version")).toBeUndefined();
    expect(scriptOf("pnpm exec vitest")).toBeUndefined();
    expect(scriptOf("npm run")).toBeUndefined();
    expect(scriptOf("pnpm install")).toBeUndefined();
  });
});

describe("script-exists", () => {
  test("flags a script detection did not find, in recipes, filters and probes", async () => {
    const ops = {
      commands: [
        { name: "a", command: "pnpm test" },
        { name: "b", command: "pnpm bogus" },
      ],
    };
    expect(await runCrossChecks(["script-exists"], ops, ioWith([]))).toEqual([
      expect.objectContaining({ pointer: "/commands/1/command", level: "error" }),
    ]);
    const filters = { filters: [{ command: "npm run nope" }] };
    expect(await runCrossChecks(["script-exists"], filters, ioWith([]))).toHaveLength(1);
    const probes = [{ kind: "tool", run: { command: "yarn missing" } }];
    expect((await runCrossChecks(["script-exists"], probes, ioWith([])))[0]?.pointer).toBe(
      "/0/run/command",
    );
  });

  test("is silent without detection facts", async () => {
    const io: CheckIo = { cfg: { ...CFG, detected: undefined }, exists: async () => false };
    const ops = { commands: [{ name: "b", command: "pnpm bogus" }] };
    expect(await runCrossChecks(["script-exists"], ops, io)).toEqual([]);
  });
});

describe("path-exists", () => {
  test("checks scan roots and the enrich context file", async () => {
    const tools = { paths: ["src", "missing"] };
    expect(await runCrossChecks(["path-exists"], tools, ioWith(["src"]))).toEqual([
      expect.objectContaining({ pointer: "/paths/1" }),
    ]);
    const enrich = { job: "enrich", contextFile: "threads/index.md" };
    expect(await runCrossChecks(["path-exists"], enrich, ioWith([]))).toEqual([
      expect.objectContaining({ pointer: "/contextFile" }),
    ]);
    expect(await runCrossChecks(["path-exists"], { job: "control" }, ioWith([]))).toEqual([]);
  });
});

describe("probe checks", () => {
  test("the control probe must match a deny pattern, defaults included", async () => {
    expect(await runCrossChecks(["probe-matches-pattern"], { job: "control" }, ioWith([]))).toEqual(
      [],
    );
    const bad = { job: "control", denyPatterns: ["^git push"], probeCommand: "sudo true" };
    expect(await runCrossChecks(["probe-matches-pattern"], bad, ioWith([]))).toHaveLength(1);
  });

  test("model-routing probes must name a task or an app task type", async () => {
    const routing = {
      default: { floor: "haiku", ceiling: "sonnet" },
      tasks: [{ type: "triage" }],
      probes: { cheap: { type: "harness-check" }, expensive: { type: "nope" } },
    };
    expect(await runCrossChecks(["probe-type-exists"], routing, ioWith([]))).toEqual([
      expect.objectContaining({ pointer: "/probes/expensive/type", level: "error" }),
    ]);
  });
});

describe("warnings", () => {
  test("loopback hosts for readiness urls and scope hosts", async () => {
    const probes = [
      { kind: "reach", run: { url: "http://127.0.0.1:8080/status" } },
      { kind: "reach", run: { url: "https://prod.example.com/status" } },
    ];
    expect(
      (await runCrossChecks(["loopback-host"], probes, ioWith([]))).map((f) => f.pointer),
    ).toEqual(["/1/run/url"]);
    const scope = {
      scope: { inScopeHosts: ["localhost:3000", "api.github.com", "*.example.com"] },
    };
    expect(
      (await runCrossChecks(["loopback-host"], scope, ioWith([]))).map((f) => f.pointer),
    ).toEqual(["/scope/inScopeHosts/2"]);
  });

  test("safe recipes that look like they write, jq over text, unknown GitHub fields", async () => {
    const ops = {
      commands: [
        { command: "pnpm build", safe: true },
        { command: "pnpm format --check", safe: true },
        { command: "pnpm test", safe: true },
      ],
    };
    expect(
      (await runCrossChecks(["safe-looks-mutating"], ops, ioWith([]))).map((f) => f.pointer),
    ).toEqual(["/commands/0/safe"]);
    const filters = {
      filters: [
        { command: "pnpm test", filter: { kind: "jq" } },
        { command: "pnpm test --reporter json", filter: { kind: "jq" } },
      ],
    };
    expect(await runCrossChecks(["jq-needs-json"], filters, ioWith([]))).toHaveLength(1);
    const ei = { requiredFields: ["default_branch", "last_commit_date"] };
    expect((await runCrossChecks(["github-field-known"], ei, ioWith([])))[0]?.pointer).toBe(
      "/requiredFields/1",
    );
  });

  test("semgrep languages, threads dir in the build tree, existing skill dir", async () => {
    const tools = { rule: { languages: ["typescript", "TypeScript5"] } };
    expect((await runCrossChecks(["semgrep-language-known"], tools, ioWith([])))[0]?.pointer).toBe(
      "/rule/languages/1",
    );
    expect(
      await runCrossChecks(
        ["threads-dir-outside-build"],
        { threadsDir: "src/threads" },
        ioWith([]),
      ),
    ).toHaveLength(1);
    expect(
      await runCrossChecks(["threads-dir-outside-build"], { threadsDir: "threads" }, ioWith([])),
    ).toEqual([]);
    const skills = { name: "handoff-bundle" };
    expect(
      await runCrossChecks(["skill-dir-free"], skills, ioWith([".claude/skills/handoff-bundle"])),
    ).toHaveLength(1);
    expect(await runCrossChecks(["skill-dir-free"], skills, ioWith([]))).toEqual([]);
  });
});
