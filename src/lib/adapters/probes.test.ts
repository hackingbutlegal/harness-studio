import { describe, expect, test } from "vitest";

import { runProbes, tokenizeCommand } from "@/lib/adapters/probes";
import type { ReadinessProbe, TargetConfig } from "@/lib/config/target-config";
import type { RunOptions, RunResult, Runner } from "@/lib/evidence/git";

function cfgWith(readiness: ReadinessProbe[]): TargetConfig {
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
    readiness,
    commandAllowlist: [],
    containerEngine: "docker",
  };
}

interface Call {
  argv: string[];
  opts: RunOptions | undefined;
}

function scriptedRunner(calls: Call[], result: Partial<RunResult>): Runner {
  return async (cmd, args, opts) => {
    calls.push({ argv: [cmd, ...args], opts });
    return { code: 0, stdout: "", stderr: "", ...result };
  };
}

const URL_PROBE: ReadinessProbe = {
  kind: "reach",
  run: {
    url: "http://localhost:8080/health",
    identityField: "service.name",
    identityEquals: "demo",
  },
};

describe("tokenizeCommand", () => {
  test.each([
    ["npm test", ["npm", "test"]],
    ["  a   b\tc  ", ["a", "b", "c"]],
    [`echo 'hello world' "two words"`, ["echo", "hello world", "two words"]],
    [`grep "it's" file`, ["grep", "it's", "file"]],
    [`a'b c'd`, ["ab cd"]],
    [`say ""`, ["say", ""]],
    ["echo $HOME *.ts", ["echo", "$HOME", "*.ts"]],
    ["a\u00a0b c", ["a\u00a0b", "c"]],
    ["a\\b c\\ d", ["a\\b", "c\\", "d"]],
    ["a\r\nb", ["a", "b"]],
  ])("tokenizes %j", (command, expected) => {
    expect(tokenizeCommand(command)).toEqual(expected);
  });

  test.each([`echo 'oops`, `echo "oops`])("throws on a dangling quote in %j", (command) => {
    expect(() => tokenizeCommand(command)).toThrow(/unterminated/);
  });

  test("throws on an empty command", () => {
    expect(() => tokenizeCommand("   ")).toThrow(/empty/);
  });
});

describe("runProbes command probes", () => {
  test("runs the tokenized command in the repo with a 30s timeout", async () => {
    const calls: Call[] = [];
    const cfg = cfgWith([{ kind: "tool", run: { command: `node -e "ok()"` } }]);
    const results = await runProbes(
      cfg,
      scriptedRunner(calls, { stdout: " out ", stderr: "err\n" }),
    );
    expect(calls).toEqual([
      { argv: ["node", "-e", "ok()"], opts: { cwd: "/repo", timeoutMs: 30_000 } },
    ]);
    expect(results).toEqual([{ kind: "tool", ok: true, output: "out err" }]);
  });

  test("a non-zero exit is not ok", async () => {
    const cfg = cfgWith([{ kind: "normal-operation", run: { command: "false" } }]);
    const results = await runProbes(cfg, scriptedRunner([], { code: 1, stderr: "nope" }));
    expect(results).toEqual([{ kind: "normal-operation", ok: false, output: "nope" }]);
  });

  test("truncates output to 4000 chars, keeping the head and the last 1000", async () => {
    const cfg = cfgWith([{ kind: "tool", run: { command: "big" } }]);
    const stdout = `${"y".repeat(5000)}\nfinal line`;
    const results = await runProbes(cfg, scriptedRunner([], { stdout }));
    const output = results[0]?.output ?? "";
    expect(output).toHaveLength(4000);
    expect(output.startsWith("yyyy")).toBe(true);
    expect(output).toContain("[… output cut …]");
    expect(output.endsWith("final line")).toBe(true);
    expect(output.slice(-1000)).toBe(stdout.slice(-1000));
  });

  test("a command the runner killed at its time limit is marked timedOut", async () => {
    const cfg = cfgWith([{ kind: "normal-operation", run: { command: "slow" } }]);
    const results = await runProbes(
      cfg,
      scriptedRunner([], { code: 124, stdout: "building…\n", stderr: "[runner] timed out\n" }),
    );
    expect(results).toEqual([
      {
        kind: "normal-operation",
        ok: false,
        output: "building…\n[runner] timed out",
        timedOut: true,
      },
    ]);
  });

  test("a non-zero exit that is not the timeout code carries no timedOut flag", async () => {
    const cfg = cfgWith([{ kind: "tool", run: { command: "false" } }]);
    const results = await runProbes(cfg, scriptedRunner([], { code: 1, stderr: "x" }));
    expect(results[0]).not.toHaveProperty("timedOut");
  });
});

describe("runProbes URL probes", () => {
  test("calls curl and is ok when the identity field matches", async () => {
    const calls: Call[] = [];
    const body = JSON.stringify({ service: { name: "demo" } });
    const results = await runProbes(cfgWith([URL_PROBE]), scriptedRunner(calls, { stdout: body }));
    expect(calls[0]?.argv).toEqual([
      "curl",
      "-sS",
      "-f",
      "--max-time",
      "15",
      "--proto",
      "=http,https",
      "--",
      "http://localhost:8080/health",
    ]);
    expect(results).toEqual([{ kind: "reach", ok: true, output: body }]);
  });

  test.each([
    ["mismatched identity", JSON.stringify({ service: { name: "other" } })],
    ["missing field", JSON.stringify({ service: {} })],
    ["non-object parent", JSON.stringify({ service: "demo" })],
    ["non-string identity", JSON.stringify({ service: { name: ["demo"] } })],
    ["non-JSON body", "<html>demo</html>"],
  ])("is not ok for %s and reports the body", async (_label, body) => {
    const results = await runProbes(cfgWith([URL_PROBE]), scriptedRunner([], { stdout: body }));
    expect(results).toEqual([{ kind: "reach", ok: false, output: body }]);
  });

  test.each(["-K/etc/passwd", "file:///etc/passwd", "gopher://x", "HTTP://x", " http://x"])(
    "refuses url %j without calling the runner",
    async (url) => {
      const calls: Call[] = [];
      const probe: ReadinessProbe = { kind: "reach", run: { ...URL_PROBE.run, url } };
      const results = await runProbes(cfgWith([probe]), scriptedRunner(calls, {}));
      expect(calls).toHaveLength(0);
      expect(results).toEqual([
        {
          kind: "reach",
          ok: false,
          output: expect.stringMatching(/only http:\/\/ and https:\/\//),
        },
      ]);
    },
  );

  test("an HTTP error (curl exit 22) is not ok even when the body identity matches", async () => {
    const run = scriptedRunner([], {
      code: 22,
      stdout: JSON.stringify({ service: { name: "demo" } }),
      stderr: "curl: (22) The requested URL returned error: 500\n",
    });
    const results = await runProbes(cfgWith([URL_PROBE]), run);
    expect(results).toEqual([
      { kind: "reach", ok: false, output: "curl: (22) The requested URL returned error: 500" },
    ]);
  });

  test("reports stderr when curl fails", async () => {
    const run = scriptedRunner([], { code: 7, stderr: "curl: (7) Failed to connect\n" });
    const results = await runProbes(cfgWith([URL_PROBE]), run);
    expect(results).toEqual([{ kind: "reach", ok: false, output: "curl: (7) Failed to connect" }]);
  });
});

describe("runProbes URL probes with insecureTls", () => {
  const httpsRun = { ...URL_PROBE.run, url: "https://localhost:8443/health" };

  test("passes -k right after -sS when insecureTls is true", async () => {
    const calls: Call[] = [];
    const probe: ReadinessProbe = { kind: "reach", run: { ...httpsRun, insecureTls: true } };
    await runProbes(cfgWith([probe]), scriptedRunner(calls, { stdout: "{}" }));
    expect(calls[0]?.argv).toEqual([
      "curl",
      "-sS",
      "-k",
      "-f",
      "--max-time",
      "15",
      "--proto",
      "=http,https",
      "--",
      "https://localhost:8443/health",
    ]);
  });

  test.each([false, undefined])("omits -k when insecureTls is %s", async (insecureTls) => {
    const calls: Call[] = [];
    const run = insecureTls === undefined ? httpsRun : { ...httpsRun, insecureTls };
    await runProbes(cfgWith([{ kind: "reach", run }]), scriptedRunner(calls, { stdout: "{}" }));
    expect(calls[0]?.argv).toEqual([
      "curl",
      "-sS",
      "-f",
      "--max-time",
      "15",
      "--proto",
      "=http,https",
      "--",
      "https://localhost:8443/health",
    ]);
  });

  test("keeps -k with an expected status, where -f is dropped", async () => {
    const calls: Call[] = [];
    const probe: ReadinessProbe = {
      kind: "reach",
      run: { ...httpsRun, expectStatus: 401, insecureTls: true },
    };
    await runProbes(cfgWith([probe]), scriptedRunner(calls, { stdout: "{}\n401" }));
    expect(calls[0]?.argv.slice(0, 4)).toEqual(["curl", "-sS", "-k", "--max-time"]);
  });
});

describe("runProbes error isolation", () => {
  test("a throwing probe becomes ok:false and the others still run", async () => {
    const calls: Call[] = [];
    const cfg = cfgWith([
      { kind: "reach", run: { command: `echo 'dangling` } },
      { kind: "tool", run: { command: "ok-tool" } },
    ]);
    const results = await runProbes(cfg, scriptedRunner(calls, { stdout: "fine" }));
    expect(results[0]).toEqual({
      kind: "reach",
      ok: false,
      output: expect.stringMatching(/^probe error: .*unterminated/),
    });
    expect(results[1]).toEqual({ kind: "tool", ok: true, output: "fine" });
    expect(calls).toHaveLength(1);
  });

  test("a rejecting runner becomes ok:false", async () => {
    const run: Runner = async () => {
      throw new Error("spawn exploded");
    };
    const results = await runProbes(cfgWith([URL_PROBE]), run);
    expect(results).toEqual([{ kind: "reach", ok: false, output: "probe error: spawn exploded" }]);
  });

  test("an empty readiness list yields no results", async () => {
    expect(await runProbes(cfgWith([]), scriptedRunner([], {}))).toEqual([]);
  });
});

const SESSION_PROBE: ReadinessProbe = {
  kind: "normal-operation",
  run: {
    url: "http://127.0.0.1:8080/api/session",
    method: "POST",
    body: "username=bad&password=bad",
    expectStatus: 400,
    identityField: "error",
    identityEquals: "bad_credentials",
  },
};

describe("runProbes URL probes with an expected status", () => {
  const errorBody = JSON.stringify({ error: "bad_credentials" });

  test("POSTs the body as data without -f and reads the status curl appends", async () => {
    const calls: Call[] = [];
    const run = scriptedRunner(calls, { stdout: `${errorBody}\n400` });
    const results = await runProbes(cfgWith([SESSION_PROBE]), run);
    expect(calls[0]?.argv).toEqual([
      "curl",
      "-sS",
      "--max-time",
      "15",
      "--proto",
      "=http,https",
      "-o",
      "-",
      "-w",
      "\n%{http_code}",
      "-X",
      "POST",
      "--data-raw",
      "username=bad&password=bad",
      "--",
      "http://127.0.0.1:8080/api/session",
    ]);
    expect(results).toEqual([
      { kind: "normal-operation", ok: true, output: `HTTP 400: ${errorBody}` },
    ]);
  });

  test("a 200 when 400 is expected is not ok, even with a matching identity", async () => {
    const run = scriptedRunner([], { stdout: `${errorBody}\n200` });
    const [result] = await runProbes(cfgWith([SESSION_PROBE]), run);
    expect(result).toEqual({
      kind: "normal-operation",
      ok: false,
      output: `HTTP 200: ${errorBody}`,
    });
  });

  test("the expected status with a different identity is not ok", async () => {
    const run = scriptedRunner([], { stdout: `${JSON.stringify({ error: "other" })}\n400` });
    const [result] = await runProbes(cfgWith([SESSION_PROBE]), run);
    expect(result?.ok).toBe(false);
  });

  test("a missing or non-numeric status line is not ok", async () => {
    for (const stdout of [errorBody, `${errorBody}\nabc`, ""]) {
      const [result] = await runProbes(cfgWith([SESSION_PROBE]), scriptedRunner([], { stdout }));
      expect(result?.ok).toBe(false);
    }
  });

  test("a GET with an expected status sends no method or data flags", async () => {
    const calls: Call[] = [];
    const probe: ReadinessProbe = {
      kind: "reach",
      run: { ...URL_PROBE.run, expectStatus: 401 },
    };
    await runProbes(cfgWith([probe]), scriptedRunner(calls, { stdout: "{}\n401" }));
    expect(calls[0]?.argv).not.toContain("-X");
    expect(calls[0]?.argv).not.toContain("--data-raw");
    expect(calls[0]?.argv).not.toContain("-f");
  });

  test("a POST without an expected status keeps -f", async () => {
    const calls: Call[] = [];
    const probe: ReadinessProbe = { kind: "reach", run: { ...URL_PROBE.run, method: "POST" } };
    await runProbes(cfgWith([probe]), scriptedRunner(calls, { stdout: "{}" }));
    expect(calls[0]?.argv.slice(0, 3)).toEqual(["curl", "-sS", "-f"]);
    expect(calls[0]?.argv).toContain("POST");
  });

  test("a transport failure reports curl's stderr", async () => {
    const run = scriptedRunner([], { code: 7, stderr: "curl: (7) Failed to connect\n" });
    const [result] = await runProbes(cfgWith([SESSION_PROBE]), run);
    expect(result).toEqual({
      kind: "normal-operation",
      ok: false,
      output: "curl: (7) Failed to connect",
    });
  });
});
