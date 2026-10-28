import { describe, expect, test } from "vitest";

import { unavailableHost } from "@/lib/agent/fake-runner";
import { BadRequestError } from "@/lib/api/errors";
import { contextManagement } from "@/lib/components/context-management";
import type { ContextFilter } from "@/lib/components/context-management/config";
import { getComponent } from "@/lib/components/registry";
import type { EvalCtx, GenCtx } from "@/lib/components/types";
import type { TargetConfig } from "@/lib/config/target-config";
import type { Runner } from "@/lib/evidence/git";

const SHA = "0123456789abcdef0123456789abcdef01234567";

const GREP: ContextFilter = {
  name: "errors",
  question: "Which errors did the api log?",
  command: "docker compose logs --no-color api",
  filter: { kind: "grep", pattern: "ERROR" },
  predicate: { kind: "contains", text: "ERROR db timeout" },
};

const JQ: ContextFilter = {
  name: "ports",
  question: "Which ports are published?",
  command: "docker compose ps --format json",
  filter: { kind: "jq", expr: "[.[].Port]" },
  predicate: { kind: "jq", test: "index(8080) != null" },
};

const noComponents: TargetConfig = {
  id: "demo",
  repoPath: "/repo",
  studioPath: "/repo_studio",
  usage: "run-from-studio",
  label: "Demo",
  task: "run the demo",
  agentInstructionFile: "CLAUDE.md",
  hooksFile: ".claude/settings.json",
  orchestration: { adapter: "no-runtime", handle: {} },
  readiness: [],
  commandAllowlist: [],
  containerEngine: "docker",
};

const cfg: TargetConfig = {
  ...noComponents,
  components: { "context-management": { filters: [GREP, JQ] } },
};

function genCtx(files: Record<string, string>, target: TargetConfig = cfg): GenCtx {
  return {
    cfg: target,
    readFile: async (p) => files[p] ?? null,
    readTarget: async (p) => files[p] ?? null,
  };
}

async function applied(files: Record<string, string> = {}): Promise<Record<string, string>> {
  const plan = await contextManagement.plan(genCtx(files));
  return { ...files, ...Object.fromEntries(plan.changes.map((c) => [c.path, c.after])) };
}

const REV_PARSE = ["-C", "/repo", "-c", "core.fsmonitor=false", "rev-parse", "HEAD"].join(" ");

function evalCtx(files: Record<string, string>, target: TargetConfig, calls: string[]): EvalCtx {
  const run: Runner = async (cmd, args) => {
    calls.push(`${cmd} ${args.join(" ")}`);
    if (cmd === "git" && args.join(" ") === REV_PARSE) {
      return { code: 0, stdout: `${SHA}\n`, stderr: "" };
    }
    return { code: 1, stdout: "", stderr: `unexpected command ${cmd}` };
  };
  return {
    cfg: target,
    agent: unavailableHost(),
    adapter: {
      start: async () => ({ runId: "r1", label: "l" }),
      stop: async () => undefined,
      status: async () => ({ running: false, detail: "" }),
      readiness: async () => [],
    },
    run,
    readFile: async (p) => files[p] ?? null,
    readTarget: async (p) => files[p] ?? null,
    writeWorkFile: async (rel) => `/repo_studio/.work/${rel}`,
    now: () => new Date("2026-10-27T12:00:00.000Z"),
  };
}

describe("contextManagement metadata", () => {
  test("is registered under its name with the contract fields", () => {
    expect(getComponent("context-management")).toBe(contextManagement);
    expect(contextManagement.title).toBe("Context Management");
    expect(contextManagement.dependsOn).toEqual([]);
    expect(contextManagement.evidenceFile).toBe(".work/evidence/context-management.md");
  });

  test("describe explains the problem and the check in a few sentences", () => {
    const text = contextManagement.describe();
    const sentences = text.split(/(?<=\.) /).length;
    expect(sentences).toBeGreaterThanOrEqual(3);
    expect(sentences).toBeLessThanOrEqual(5);
    expect(text).toMatch(/predicate/);
    expect(text).toMatch(/smaller/);
  });
});

describe("contextManagement.plan", () => {
  test("without a config entry it throws a BadRequestError that shows an example", async () => {
    const promise = contextManagement.plan(genCtx({}, noComponents));
    await expect(promise).rejects.toThrow(BadRequestError);
    await expect(contextManagement.plan(genCtx({}, noComponents))).rejects.toThrow(
      /target "demo" has no "context-management" entry.*"filters":\[\{"name":"errors"/,
    );
  });

  test("proposes the instruction file, then each filter's file and script", async () => {
    const plan = await contextManagement.plan(genCtx({}));
    expect(plan.changes.map((c) => c.path)).toEqual([
      "CLAUDE.md",
      "filters/errors.grep",
      "scripts/filter-errors.sh",
      "filters/ports.jq",
      "scripts/filter-ports.sh",
    ]);
    expect(plan.changes.every((c) => c.before === null)).toBe(true);
  });

  test("merges its marker block after existing instruction content", async () => {
    const plan = await contextManagement.plan(genCtx({ "CLAUDE.md": "# Mine\n" }));
    const after = plan.changes[0]?.after ?? "";
    expect(after.startsWith("# Mine\n")).toBe(true);
    expect(after).toContain("<!-- harness-studio:context-management -->");
    expect(after).toContain("- run `bash scripts/filter-ports.sh` instead of");
  });

  test("re-planning on the applied contents is a no-op for every change", async () => {
    const files = await applied({ "CLAUDE.md": "# Mine\n" });
    const second = await contextManagement.plan(genCtx(files));
    for (const change of second.changes) {
      expect(change.before).toBe(change.after);
    }
  });

  test("planning is deterministic for the same config and files", async () => {
    const first = await contextManagement.plan(genCtx({ "CLAUDE.md": "# C\n" }));
    const second = await contextManagement.plan(genCtx({ "CLAUDE.md": "# C\n" }));
    expect(second.id).toBe(first.id);
  });

  test("a config value containing a harness-studio marker is a BadRequestError", async () => {
    const filter = { ...GREP, question: "<!-- harness-studio:x -->" };
    const target = { ...cfg, components: { "context-management": { filters: [filter] } } };
    await expect(contextManagement.plan(genCtx({}, target))).rejects.toThrow(BadRequestError);
  });

  test("a command that cannot be tokenized is a BadRequestError naming the filter", async () => {
    const filter = { ...GREP, command: "docker 'unterminated" };
    const target = { ...cfg, components: { "context-management": { filters: [filter] } } };
    await expect(contextManagement.plan(genCtx({}, target))).rejects.toThrow(
      /filter "errors" command cannot be split/,
    );
  });
});

describe("contextManagement.missing", () => {
  test("names the absent config entry", async () => {
    expect(await contextManagement.missing(genCtx({}, noComponents))).toEqual([
      'components["context-management"] in the target config (not set; add it on the Generate tab)',
    ]);
  });

  test("lists the marker block and every generated file the repo lacks", async () => {
    expect(await contextManagement.missing(genCtx({ "CLAUDE.md": "# C\n" }))).toEqual([
      "CLAUDE.md (no context-management marker block)",
      "filters/errors.grep",
      "scripts/filter-errors.sh",
      "filters/ports.jq",
      "scripts/filter-ports.sh",
    ]);
  });

  test("is empty once the plan is applied", async () => {
    expect(await contextManagement.missing(genCtx(await applied()))).toEqual([]);
  });

  test("reports malformed markers instead of throwing", async () => {
    const files = {
      ...(await applied()),
      "CLAUDE.md": "<!-- harness-studio:context-management -->\n",
    };
    const [first] = await contextManagement.missing(genCtx(files));
    expect(first).toMatch(/^CLAUDE\.md \(malformed marker block/);
  });
});

describe("contextManagement.evaluate when not built", () => {
  test("is not-established, names what is missing and runs nothing but git", async () => {
    const calls: string[] = [];
    const files = await applied();
    delete files["scripts/filter-ports.sh"];
    const r = await contextManagement.evaluate(evalCtx(files, cfg, calls));
    const message = "component not built: scripts/filter-ports.sh; run Generate and apply first";
    expect(r.state).toBe("not-established");
    expect(r.gap).toBe(message);
    expect(r.interpreted).toEqual([message]);
    expect(r.observed).toEqual(["missing: scripts/filter-ports.sh"]);
    expect(calls).toEqual([`git ${REV_PARSE}`]);
    expect(r.targetRevision).toBe(SHA);
    expect(r.ranAt).toBe("2026-10-27T12:00:00.000Z");
    expect(r.limit).toMatch(/^nothing was run/);
  });

  test("without a config entry it is not-established and names the config", async () => {
    const r = await contextManagement.evaluate(evalCtx({}, noComponents, []));
    expect(r.state).toBe("not-established");
    expect(r.gap).toContain(
      'components["context-management"] in the target config (not set; add it on the Generate tab)',
    );
  });
});
