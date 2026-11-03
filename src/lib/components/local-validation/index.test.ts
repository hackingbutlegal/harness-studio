import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { describe, expect, test } from "vitest";

import { unavailableHost } from "@/lib/agent/fake-runner";
import type { Adapter, ProbeResult } from "@/lib/adapters/types";
import { localValidation } from "@/lib/components/local-validation";
import { IDENTITY_CHECK_SNIPPET } from "@/lib/components/local-validation/scripts";
import { getComponent } from "@/lib/components/registry";
import type { EvalCtx, GenCtx } from "@/lib/components/types";
import type { TargetConfig } from "@/lib/config/target-config";
import type { Runner } from "@/lib/evidence/git";
import { generatedMarker } from "@/lib/generation/header";

const SHA = "0123456789abcdef0123456789abcdef01234567";

const baseCfg: TargetConfig = {
  id: "demo",
  repoPath: "/repo",
  studioPath: "/repo_studio",
  usage: "run-from-studio",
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
      run: {
        url: "http://localhost:8080/api/items",
        identityField: "meta.app",
        identityEquals: "demo",
      },
    },
  ],
  commandAllowlist: ["curl", "psql"],
  containerEngine: "docker",
};

/** A generation context over studio `files`; `repoFiles` is what the target repo holds. */
function genCtx(
  files: Record<string, string>,
  cfg: TargetConfig = baseCfg,
  repoFiles: Record<string, string> = {},
): GenCtx {
  return {
    cfg,
    readFile: async (p) => files[p] ?? null,
    readTarget: async (p) => repoFiles[p] ?? null,
  };
}

function genCtxWithInstruction(content: string): GenCtx {
  return genCtx({ "CLAUDE.md": content });
}

function scriptedAdapter(probes: ProbeResult[], readinessCalls: string[] = []): Adapter {
  return {
    start: async () => ({ runId: "r1", label: "io.harness-studio.run=r1" }),
    stop: async () => undefined,
    status: async () => ({ running: false, detail: "api: running, db: exited" }),
    readiness: async (cfg) => {
      readinessCalls.push(cfg.id);
      return probes;
    },
  };
}

const BUILT: Record<string, string> = {
  "CLAUDE.md": [
    "# C",
    "<!-- harness-studio:local-validation -->",
    "body",
    "<!-- /harness-studio:local-validation -->",
    "",
  ].join("\n"),
  "scripts/lab-up.sh": "#!/usr/bin/env bash\n",
  "scripts/readiness.sh": "#!/usr/bin/env bash\n",
  "scripts/stop.sh": "#!/usr/bin/env bash\n",
};

function readFrom(files: Record<string, string>): EvalCtx["readFile"] {
  return async (p) => files[p] ?? null;
}

const REV_PARSE_ARGS = ["-C", "/repo", "-c", "core.fsmonitor=false", "rev-parse", "HEAD"];

const shaRunner: Runner = async (cmd, args) => {
  if (cmd === "git" && args.join("\0") === REV_PARSE_ARGS.join("\0")) {
    return { code: 0, stdout: `${SHA}\n`, stderr: "" };
  }
  return { code: 1, stdout: "", stderr: `unexpected command ${cmd}` };
};

function evalCtx(probes: ProbeResult[]): EvalCtx {
  return {
    cfg: baseCfg,
    adapter: scriptedAdapter(probes),
    run: shaRunner,
    readFile: readFrom(BUILT),
    readTarget: readFrom(BUILT),
    writeWorkFile: async (rel) => `/repo_studio/.work/${rel}`,
    now: () => new Date("2026-10-27T12:00:00.000Z"),
    agent: unavailableHost(),
  };
}

function evalCtxFalse200(): EvalCtx {
  return evalCtx([
    { kind: "reach", ok: true, output: "HTTP 200" },
    { kind: "tool", ok: true, output: "psql 16.2" },
    { kind: "normal-operation", ok: false, output: "500: db connection refused" },
  ]);
}

function shellQuoted(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function changeFor(changes: { path: string; after: string }[], path: string): string {
  const change = changes.find((c) => c.path === path);
  if (change === undefined) {
    throw new Error(`no change planned for ${path}`);
  }
  return change.after;
}

describe("localValidation.plan", () => {
  test(
    "local-validation plan merges a marker block into the instruction file " + "idempotently",
    async () => {
      const p1 = await localValidation.plan(genCtxWithInstruction("# C\n"));
      const after = p1.changes[0]?.after ?? "";
      const p2 = await localValidation.plan(genCtxWithInstruction(after));
      expect(p2.changes[0]?.after).toBe(after);
      expect(after.startsWith("# C\n")).toBe(true);
      expect(after).toContain("<!-- harness-studio:local-validation -->");
    },
  );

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
    expect(body).toContain(
      "These recipes operate on YOUR stack (started by you, adopted by the studio: status and " +
        "readiness only). Runs the studio starts itself carry `io.harness-studio.run=<runId>` " +
        "and are torn down through the Lab API, never by these scripts. " +
        "`bash scripts/stop.sh` stops the stack you started.",
    );
    expect(body).not.toContain("Containers this harness starts carry");
    expect(body).toMatch(/blocked/);
    expect(body).not.toContain("@/repo/CLAUDE.md");
  });

  test("imports the repo's own instruction file when the repo has one", async () => {
    const repoFiles = { "CLAUDE.md": "# The repo's rules\n" };
    const plan = await localValidation.plan(genCtx({}, baseCfg, repoFiles));
    const body = changeFor(plan.changes, "CLAUDE.md");
    expect(body).toContain(
      "## Local validation\n\n@/repo/CLAUDE.md\n\nThe line above imports the repo's own " +
        "instruction file, so its rules load in a session\nstarted from this studio folder.\n",
    );
    expect(body).not.toContain("# The repo's rules");
    expect(body).toContain("bash scripts/readiness.sh");
    expect(body).toContain("bash scripts/lab-up.sh");
    expect(body).toContain("bash scripts/stop.sh");
    expect(body).toMatch(/plain argv: no pipes, globs, or `\$VAR`/);
    expect(body).toContain("- network: only localhost:8080");
    expect(body).toContain("Use only known-bad or seeded credentials; never real ones.");
  });
});

describe("localValidation.plan boundary and determinism", () => {
  test("the network boundary lists each url probe host once, or only localhost", async () => {
    const urlProbe = (url: string) => ({
      kind: "normal-operation" as const,
      run: { url, identityField: "app", identityEquals: "demo" },
    });
    const withHosts: TargetConfig = {
      ...baseCfg,
      readiness: [
        urlProbe("http://127.0.0.1:3000/a"),
        urlProbe("https://api.localhost/b"),
        urlProbe("http://127.0.0.1:3000/c"),
      ],
    };
    const hosts = changeFor(
      (await localValidation.plan(genCtx({}, withHosts))).changes,
      "CLAUDE.md",
    );
    expect(hosts).toContain("- network: only 127.0.0.1:3000, api.localhost");
    const none: TargetConfig = { ...baseCfg, readiness: [] };
    const local = changeFor((await localValidation.plan(genCtx({}, none))).changes, "CLAUDE.md");
    expect(local).toContain("- network: only localhost");
  });

  test("a url probe that does not parse makes plan throw naming the probe", async () => {
    const cfg: TargetConfig = {
      ...baseCfg,
      readiness: [
        { kind: "reach", run: { url: "not a url", identityField: "a", identityEquals: "b" } },
      ],
    };
    await expect(localValidation.plan(genCtx({}, cfg))).rejects.toThrow(/probe 1 \(reach\)/);
  });

  test("planning is deterministic for the same config and files", async () => {
    const files = { "CLAUDE.md": "# C\n" };
    const first = await localValidation.plan(genCtx(files));
    const second = await localValidation.plan(genCtx(files));
    expect(second.id).toBe(first.id);
  });
});

describe("localValidation.plan scripts", () => {
  test("scripts are strict bash and single-quote the compose file", async () => {
    const plan = await localValidation.plan(genCtx({}));
    for (const path of ["scripts/lab-up.sh", "scripts/readiness.sh", "scripts/stop.sh"]) {
      const script = changeFor(plan.changes, path);
      expect(script.startsWith("#!/usr/bin/env bash\n")).toBe(true);
      expect(script).toContain("set -euo pipefail");
      expect(script.split("\n")[1]).toBe(generatedMarker("local-validation"));
    }
    expect(changeFor(plan.changes, "scripts/lab-up.sh")).toContain(
      "'docker' compose -p 'demo' -f 'compose.yml' up -d",
    );
    expect(changeFor(plan.changes, "scripts/stop.sh")).toContain(
      "'docker' compose -p 'demo' -f 'compose.yml' stop",
    );
  });

  test("scripts cd to the repo by its absolute path, not from their own location", async () => {
    const plan = await localValidation.plan(genCtx({}));
    for (const path of ["scripts/lab-up.sh", "scripts/readiness.sh", "scripts/stop.sh"]) {
      const script = changeFor(plan.changes, path);
      expect(script).toContain(`set -euo pipefail\n`);
      expect(script).toContain(`REPO_ROOT='/repo'\ncd "$REPO_ROOT"\n`);
      expect(script).not.toContain('dirname "$0"');
    }
  });

  test("lab-up and stop say they act on the human's own stack, not studio runs", async () => {
    const plan = await localValidation.plan(genCtx({}));
    for (const path of ["scripts/lab-up.sh", "scripts/stop.sh"]) {
      const script = changeFor(plan.changes, path);
      expect(script).toContain("# Operates on YOUR stack");
      expect(script).toContain("torn down through the Lab API, never by these scripts");
    }
  });

  test("a config value containing a single quote is shell-quoted safely", async () => {
    const cfg: TargetConfig = {
      ...baseCfg,
      orchestration: { adapter: "compose", handle: { file: "it's.yml", project: "demo" } },
      readiness: [{ kind: "tool", run: { command: `echo "it's"; touch /x` } }],
    };
    const plan = await localValidation.plan(genCtx({}, cfg));
    expect(changeFor(plan.changes, "scripts/lab-up.sh")).toContain("-f 'it'\\''s.yml'");
    expect(changeFor(plan.changes, "scripts/readiness.sh")).toContain(
      "'echo' 'it'\\''s;' 'touch' '/x' || code=$?",
    );
  });

  test("command probes run as tokenized argv, never through a shell", async () => {
    const plan = await localValidation.plan(genCtx({}));
    const script = changeFor(plan.changes, "scripts/readiness.sh");
    expect(script).toContain("'curl' '-sf' 'http://localhost:8080/' || code=$?");
    expect(script).toContain("'psql' '--version' || code=$?");
    expect(script).not.toContain("bash -c");
  });

  test("a command probe that cannot be tokenized makes plan throw naming the probe", async () => {
    const cfg: TargetConfig = {
      ...baseCfg,
      readiness: [{ kind: "tool", run: { command: "psql 'unterminated" } }],
    };
    await expect(localValidation.plan(genCtx({}, cfg))).rejects.toThrow(/probe 1 \(tool\)/);
  });

  test("the identity snippet matches a dotted path by exact string equality", () => {
    const check = (body: string, field: string, value: string): number | null =>
      spawnSync(process.execPath, ["-e", IDENTITY_CHECK_SNIPPET, "--", field, value], {
        input: body,
      }).status;
    expect(check('{"meta":{"app":"demo"}}', "meta.app", "demo")).toBe(0);
    expect(check('{"meta":{"app":"demo2"}}', "meta.app", "demo")).toBe(1);
    expect(check('{"meta":{"app":1}}', "meta.app", "1")).toBe(1);
    expect(check('{"app":"demo"}', "meta.app", "demo")).toBe(1);
    expect(check('{"toString":"x"}', "constructor", "x")).toBe(1);
    expect(check("not json", "meta.app", "demo")).toBe(1);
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

const SESSION_CFG: TargetConfig = {
  ...baseCfg,
  readiness: [
    {
      kind: "normal-operation",
      run: {
        url: "http://127.0.0.1:8080/api/session",
        method: "POST",
        body: "username=bad&password=bad",
        expectStatus: 400,
        identityField: "error",
        identityEquals: "bad_credentials",
      },
    },
  ],
};

async function readinessFor(cfg: TargetConfig): Promise<string> {
  return changeFor((await localValidation.plan(genCtx({}, cfg))).changes, "scripts/readiness.sh");
}

/**
 * Runs the readiness.sh planned for `cfg`, with the temp dir as the repo, and a stub `curl`
 * that prints `stdout` and exits 0.
 */
async function runReadinessWithCurl(cfg: TargetConfig, stdout: string): Promise<number | null> {
  const dir = await mkdtemp(join(tmpdir(), "readiness-sh-"));
  try {
    await mkdir(join(dir, "scripts"));
    await mkdir(join(dir, "bin"));
    const script = await readinessFor({ ...cfg, repoPath: dir });
    await writeFile(join(dir, "scripts", "readiness.sh"), script, "utf8");
    await writeFile(join(dir, "body"), stdout, "utf8");
    const stub = `#!/bin/sh\nprintf '%s' "$*" > "${dir}/args"\ncat "${dir}/body"\n`;
    await writeFile(join(dir, "bin", "curl"), stub, { mode: 0o755 });
    const path = [join(dir, "bin"), dirname(process.execPath), "/usr/bin", "/bin"].join(":");
    const res = spawnSync("bash", [join(dir, "scripts", "readiness.sh")], {
      env: { ...process.env, PATH: path },
    });
    return res.status;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("localValidation.plan url probes", () => {
  test("url probes fail on non-2xx and check identity with the fixed node snippet", async () => {
    const plan = await localValidation.plan(genCtx({}));
    const script = changeFor(plan.changes, "scripts/readiness.sh");
    expect(script).toContain(
      "curl -sS -f --max-time 15 --proto =http,https -- 'http://localhost:8080/api/items'",
    );
    expect(script).toContain("-- 'meta.app' 'demo' || code=1");
    expect(script).toContain(`node -e ${shellQuoted(IDENTITY_CHECK_SNIPPET)}`);
    expect(script).toMatch(/requires Node/);
    expect(script).not.toContain("grep");
  });

  test("a POST probe with an expected status mirrors the studio's own curl call", async () => {
    const script = await readinessFor(SESSION_CFG);
    expect(script).toContain(
      "response=$(curl -sS --max-time 15 --proto =http,https -o - -w '\\n%{http_code}' " +
        "-X POST --data-raw 'username=bad&password=bad' " +
        "-- 'http://127.0.0.1:8080/api/session') || code=$?",
    );
    expect(script).toContain(`if [ "$code" -eq 0 ] && [ "$status" != '400' ]; then code=1; fi`);
    expect(script).toContain("-- 'error' 'bad_credentials' || code=1");
  });

  test("the generated script passes only on the expected status and identity", async () => {
    const body = JSON.stringify({ error: "bad_credentials" });
    expect(await runReadinessWithCurl(SESSION_CFG, `${body}\n400`)).toBe(0);
    expect(await runReadinessWithCurl(SESSION_CFG, `${body}\n200`)).toBe(1);
    const other = `${JSON.stringify({ error: "x" })}\n400`;
    expect(await runReadinessWithCurl(SESSION_CFG, other)).toBe(1);
  });

  test("the instructions describe the configured POST normal-operation probe", async () => {
    const body = changeFor(
      (await localValidation.plan(genCtx({}, SESSION_CFG))).changes,
      "CLAUDE.md",
    );
    expect(body).toContain(
      "- normal-operation: POSTs to http://127.0.0.1:8080/api/session and expects HTTP 400 " +
        'with field "error" to be bad_credentials',
    );
    expect(body).toContain(
      "The configured normal-operation probe sends `POST http://127.0.0.1:8080/api/session` " +
        "and passes only on HTTP 400 with `error` equal to `bad_credentials`.",
    );
    expect(body).not.toContain("No normal-operation probe is configured");
  });

  test("the instructions describe a GET normal-operation probe without a status", async () => {
    const body = changeFor((await localValidation.plan(genCtx({}))).changes, "CLAUDE.md");
    expect(body).toContain(
      "The configured normal-operation probe sends `GET http://localhost:8080/api/items` " +
        "and passes only on any 2xx status with `meta.app` equal to `demo`.",
    );
  });

  test("the instructions describe a command normal-operation probe", async () => {
    const cfg: TargetConfig = {
      ...baseCfg,
      readiness: [{ kind: "normal-operation", run: { command: "app-cli check --deep" } }],
    };
    const body = changeFor((await localValidation.plan(genCtx({}, cfg))).changes, "CLAUDE.md");
    expect(body).toContain(
      "The configured normal-operation probe runs `app-cli check --deep`; it must exit 0 " +
        "only when the app's dependency chain works.",
    );
  });

  test("the instructions ask for a normal-operation probe when none is configured", async () => {
    const cfg: TargetConfig = { ...baseCfg, readiness: baseCfg.readiness.slice(0, 2) };
    const body = changeFor((await localValidation.plan(genCtx({}, cfg))).changes, "CLAUDE.md");
    expect(body).toContain("No normal-operation probe is configured; add one.");
    expect(body).toContain("known-bad credentials");
    expect(body).not.toContain("The configured normal-operation probe");
  });
});

describe("localValidation.plan insecureTls probes", () => {
  test("an insecureTls probe passes -k to curl and says so in the instructions", async () => {
    const cfg: TargetConfig = {
      ...baseCfg,
      readiness: [
        {
          kind: "reach",
          run: {
            url: "https://localhost:8443/health",
            insecureTls: true,
            identityField: "name",
            identityEquals: "app",
          },
        },
      ],
    };
    const { changes } = await localValidation.plan(genCtx({}, cfg));
    expect(changeFor(changes, "scripts/readiness.sh")).toContain(
      "curl -sS -k -f --max-time 15 --proto =http,https -- 'https://localhost:8443/health'",
    );
    expect(changeFor(changes, "CLAUDE.md")).toContain(
      "- reach: fetches https://localhost:8443/health (TLS certificate not verified) and " +
        'expects field "name" to be app',
    );
  });

  test("a probe without insecureTls passes no -k and no TLS note", async () => {
    const { changes } = await localValidation.plan(genCtx({}));
    expect(changeFor(changes, "scripts/readiness.sh")).not.toContain(" -k ");
    expect(changeFor(changes, "CLAUDE.md")).not.toContain("TLS certificate not verified");
  });
});

describe("localValidation.evaluate", () => {
  test(
    "evaluate on a 200-while-db-down target yields a blocked ResultRecord " +
      "with a blocker in observed",
    async () => {
      const r = await localValidation.evaluate(evalCtxFalse200());
      expect(r.state).toBe("blocked");
      expect(r.observed.join(" ")).toMatch(/normal operation|db|dependency/i);
      expect(r.observed).toContain("normal-operation probe FAILED: 500: db connection refused");
      expect(r.gap).toBe("500: db connection refused");
      expect(r.openQuestions).toEqual(["which dependency is down? inspect the container logs"]);
    },
  );

  test("blocked on a no-runtime target points at the service's own logs, not containers", async () => {
    const ctx = evalCtxFalse200();
    const cfg = { ...ctx.cfg, orchestration: { adapter: "no-runtime" as const, handle: {} } };
    const r = await localValidation.evaluate({ ...ctx, cfg });
    expect(r.state).toBe("blocked");
    expect(r.openQuestions).toEqual(["which dependency is down? inspect the service's own logs"]);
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

  test("evaluate records an unknown revision when git rev-parse fails", async () => {
    const failingGit: Runner = async () => ({ code: 128, stdout: "", stderr: "not a repo" });
    const r = await localValidation.evaluate({ ...evalCtxFalse200(), run: failingGit });
    expect(r.targetRevision).toBe("unknown");
  });

  test("a blocked record's gap is the normal-operation output; others are listed", async () => {
    const r = await localValidation.evaluate(
      evalCtx([
        { kind: "reach", ok: true, output: "200" },
        { kind: "tool", ok: false, output: "psql: not found" },
        { kind: "normal-operation", ok: false, output: "db down" },
      ]),
    );
    expect(r.state).toBe("blocked");
    expect(r.gap).toBe("db down");
    expect(r.interpreted.join(" ")).toMatch(/tool probe also failed/);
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

  test("evaluate truncates long probe output to 500 characters, keeping the tail", async () => {
    const long = `${"x".repeat(800)}\nError: the reason`;
    const r = await localValidation.evaluate(evalCtx([{ kind: "reach", ok: false, output: long }]));
    expect(r.observed[0]?.startsWith("reach probe FAILED: xxxx")).toBe(true);
    expect(r.observed[0]).toHaveLength("reach probe FAILED: ".length + 500);
    expect(r.gap).toHaveLength(500);
    expect(r.gap?.endsWith("Error: the reason")).toBe(true);
    expect(r.gap).toContain("[… output cut …]");
  });

  test("a normal-operation probe the runner killed is reported as a time limit, not a dependency", async () => {
    const probes: ProbeResult[] = [
      { kind: "reach", ok: true, output: "12.6.0" },
      { kind: "tool", ok: true, output: "v22" },
      { kind: "normal-operation", ok: false, output: "build…\n[runner] timed out", timedOut: true },
    ];
    const r = await localValidation.evaluate(evalCtx(probes));
    expect(r.state).toBe("blocked");
    expect(r.observed[2]).toBe("normal-operation probe TIMED OUT: build…\n[runner] timed out");
    expect(r.gap).toBe("probe killed at its time limit; output: build…\n[runner] timed out");
    expect(r.interpreted[0]).toMatch(/did not finish within the probe's time limit/);
    expect(r.interpreted[0]).not.toMatch(/dependency in the chain is down/);
    expect(r.interpreted.join(" ")).toMatch(
      /set the normal-operation probe in the app-owned config to a command that finishes within the limit/,
    );
    expect(r.openQuestions).toEqual(["which shorter command exercises the same dependency chain?"]);
  });
});

describe("localValidation.evaluate built state", () => {
  const PASSING: ProbeResult[] = [
    { kind: "reach", ok: true, output: "200" },
    { kind: "tool", ok: true, output: "psql" },
    { kind: "normal-operation", ok: true, output: "ok" },
  ];

  test("missing scripts make it not-established without running any probe", async () => {
    const calls: string[] = [];
    const files = { ...BUILT };
    delete files["scripts/readiness.sh"];
    delete files["scripts/stop.sh"];
    const ctx = { ...evalCtx(PASSING), adapter: scriptedAdapter(PASSING, calls) };
    const r = await localValidation.evaluate({ ...ctx, readFile: readFrom(files) });
    const message =
      "component not built: scripts/readiness.sh, scripts/stop.sh; run Generate and apply first";
    expect(r.state).toBe("not-established");
    expect(r.interpreted).toEqual([message]);
    expect(r.gap).toBe(message);
    expect(calls).toEqual([]);
    expect(r.targetRevision).toBe(SHA);
  });

  test("an instruction file without the marker block is reported as not built", async () => {
    const files = { ...BUILT, "CLAUDE.md": "# C\n" };
    const r = await localValidation.evaluate({ ...evalCtx(PASSING), readFile: readFrom(files) });
    expect(r.state).toBe("not-established");
    expect(r.gap).toBe(
      "component not built: CLAUDE.md (no local-validation marker block); " +
        "run Generate and apply first",
    );
  });

  test("a missing instruction file is reported as not built", async () => {
    const files = { ...BUILT };
    delete files["CLAUDE.md"];
    const r = await localValidation.evaluate({ ...evalCtx(PASSING), readFile: readFrom(files) });
    expect(r.gap).toContain("CLAUDE.md (no local-validation marker block)");
  });
});

describe("localValidation.evaluate blocked record", () => {
  test("records the runtime status, the next permitted action and the limit", async () => {
    const r = await localValidation.evaluate(evalCtxFalse200());
    expect(r.state).toBe("blocked");
    expect(r.observed).toContain("status: api: running, db: exited");
    expect(r.interpreted).toContain(
      "Next permitted action: inspect the failing service's logs (docker compose logs " +
        "<service>) and re-run readiness after it recovers; do not modify the target.",
    );
    expect(r.limit).toContain("no log tail is captured in this version");
    expect(r.limit).toMatch(
      /\. Proved from \/repo_studio with the repo added; start Claude Code there to get the same behaviour\.$/,
    );
  });

  test("the limit says the studio copy is unverified in the repo under copy-into-repo", async () => {
    const ctx = { ...evalCtxFalse200(), cfg: { ...baseCfg, usage: "copy-into-repo" as const } };
    const r = await localValidation.evaluate(ctx);
    expect(r.limit).toMatch(
      /\. Proved the copy in \/repo_studio; a copy you placed in the repo is not verified by this check\.$/,
    );
  });

  test("a status call that throws is recorded, and the record is still blocked", async () => {
    const ctx = evalCtxFalse200();
    const adapter: Adapter = {
      ...ctx.adapter,
      status: async () => {
        throw new Error("ps failed");
      },
    };
    const r = await localValidation.evaluate({ ...ctx, adapter });
    expect(r.state).toBe("blocked");
    expect(r.observed).toContain("status: unavailable (ps failed)");
  });

  test("a non-blocked record carries no status line", async () => {
    const r = await localValidation.evaluate(evalCtx([{ kind: "reach", ok: false, output: "" }]));
    expect(r.observed.some((line) => line.startsWith("status:"))).toBe(false);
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
