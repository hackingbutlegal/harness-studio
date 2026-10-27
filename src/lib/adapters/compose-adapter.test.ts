import { describe, expect, test } from "vitest";

import { composeAdapter, createComposeAdapter } from "@/lib/adapters/compose-adapter";
import type { TargetConfig } from "@/lib/config/target-config";
import type { RunResult, Runner } from "@/lib/evidence/git";

const cfg: TargetConfig = {
  id: "demo",
  repoPath: "/repo",
  label: "Demo",
  task: "run the demo",
  agentInstructionFile: "CLAUDE.md",
  hooksFile: ".claude/settings.json",
  orchestration: { adapter: "compose", handle: { file: "compose.yml", project: "demo" } },
  readiness: [],
  commandAllowlist: [],
  containerEngine: "docker",
};

const OK: RunResult = { code: 0, stdout: "", stderr: "" };

type Script = (argv: string[]) => Partial<RunResult> | undefined;

function scriptedRunner(calls: string[][], script: Script = () => undefined): Runner {
  return async (cmd, args) => {
    const argv = [cmd, ...args];
    calls.push(argv);
    return { ...OK, ...script(argv) };
  };
}

function recordingRunner(calls: string[][]): Runner {
  return scriptedRunner(calls);
}

function recordingWriter(): {
  writes: { path: string; content: string }[];
  writeFile: (path: string, content: string) => Promise<void>;
} {
  const writes: { path: string; content: string }[] = [];
  return {
    writes,
    writeFile: async (path, content) => {
      writes.push({ path, content });
    },
  };
}

const COMPOSE = ["docker", "compose", "-p", "demo", "-f", "compose.yml"];

describe("compose start", () => {
  test("labels every service via an override file and passes both -f flags to up -d", async () => {
    const calls: string[][] = [];
    const writer = recordingWriter();
    const adapter = createComposeAdapter({ writeFile: writer.writeFile });
    const run = scriptedRunner(calls, (argv) =>
      argv.includes("--services") ? { stdout: "web\nworker\n" } : undefined,
    );

    const result = await adapter.start(cfg, "RUN1", run);

    expect(result).toEqual({ runId: "RUN1", label: "io.harness-studio.run=RUN1" });
    const overridePath = "/repo/.work/compose-override.RUN1.yml";
    expect(writer.writes).toHaveLength(1);
    expect(writer.writes[0]?.path).toBe(overridePath);
    const content = writer.writes[0]?.content ?? "";
    expect(content).toContain('"web":');
    expect(content).toContain('"worker":');
    expect(content.match(/"io\.harness-studio\.run": "RUN1"/g)).toHaveLength(2);
    expect(calls).toEqual([
      [...COMPOSE, "config", "--services"],
      [...COMPOSE, "-f", overridePath, "up", "-d"],
    ]);
  });

  test("throws with step, code and stderr when config --services fails, and never runs up", async () => {
    const calls: string[][] = [];
    const writer = recordingWriter();
    const adapter = createComposeAdapter({ writeFile: writer.writeFile });
    const run = scriptedRunner(calls, () => ({ code: 15, stderr: "bad compose file" }));

    await expect(adapter.start(cfg, "RUN1", run)).rejects.toThrow(
      /config --services.*15.*bad compose file/s,
    );
    expect(calls.some((argv) => argv.includes("up"))).toBe(false);
    expect(writer.writes).toHaveLength(0);
  });

  test("throws with code and stderr when up -d fails", async () => {
    const calls: string[][] = [];
    const adapter = createComposeAdapter({ writeFile: recordingWriter().writeFile });
    const run = scriptedRunner(calls, (argv) =>
      argv.includes("up") ? { code: 1, stderr: "port in use" } : { stdout: "web\n" },
    );

    await expect(adapter.start(cfg, "RUN1", run)).rejects.toThrow(/up -d.*1.*port in use/s);
  });

  test("throws when config --services lists no services", async () => {
    const adapter = createComposeAdapter({ writeFile: recordingWriter().writeFile });
    await expect(adapter.start(cfg, "RUN1", recordingRunner([]))).rejects.toThrow(/no services/);
  });

  test.each(["../etc", "a b", "", "-x", "a".repeat(65)])(
    "rejects non-slug runId %j before running anything",
    async (runId) => {
      const calls: string[][] = [];
      const writer = recordingWriter();
      const adapter = createComposeAdapter({ writeFile: writer.writeFile });
      await expect(adapter.start(cfg, runId, recordingRunner(calls))).rejects.toThrow(/runId/);
      expect(calls).toHaveLength(0);
      expect(writer.writes).toHaveLength(0);
    },
  );

  test.each(["file", "project"])("throws naming the missing handle key %s", async (key) => {
    const handle = { file: "compose.yml", project: "demo", [key]: "" };
    const broken = { ...cfg, orchestration: { adapter: "compose", handle } };
    const adapter = createComposeAdapter({ writeFile: recordingWriter().writeFile });
    await expect(adapter.start(broken, "RUN1", recordingRunner([]))).rejects.toThrow(
      new RegExp(`"${key}".*"demo"`),
    );
  });

  test("throws naming the key when handle.file is absent", async () => {
    const broken = { ...cfg, orchestration: { adapter: "compose", handle: { project: "demo" } } };
    await expect(composeAdapter.status(broken, recordingRunner([]))).rejects.toThrow(/"file"/);
  });

  test("uses the configured container engine and the repo as cwd", async () => {
    const seen: { cmd: string; cwd: string | undefined }[] = [];
    const run: Runner = async (cmd, args, opts) => {
      seen.push({ cmd, cwd: opts?.cwd });
      return { ...OK, stdout: args.includes("--services") ? "web\n" : "" };
    };
    const adapter = createComposeAdapter({ writeFile: recordingWriter().writeFile });
    await adapter.start({ ...cfg, containerEngine: "podman" }, "RUN1", run);
    expect(seen).toEqual([
      { cmd: "podman", cwd: "/repo" },
      { cmd: "podman", cwd: "/repo" },
    ]);
  });
});

describe("compose stop", () => {
  test("compose stop filters by the run label only", async () => {
    const calls: string[][] = [];
    await composeAdapter.stop(cfg, "RUN1", recordingRunner(calls));
    expect(calls.some((a) => a.join(" ").includes("io.harness-studio.run=RUN1"))).toBe(true);
  });

  test("compose stop never issues a bare 'compose down' without the label filter", async () => {
    const calls: string[][] = [];
    await composeAdapter.stop(cfg, "RUN1", recordingRunner(calls));
    expect(
      calls.every((a) => !(a.includes("down") && !a.join(" ").includes("io.harness-studio.run"))),
    ).toBe(true);
  });

  test("issues only the labelled ps and no stop when nothing matches", async () => {
    const calls: string[][] = [];
    await composeAdapter.stop(cfg, "RUN1", recordingRunner(calls));
    expect(calls).toEqual([["docker", "ps", "-q", "--filter", "label=io.harness-studio.run=RUN1"]]);
  });

  test("stops exactly the containers carrying the run label", async () => {
    const calls: string[][] = [];
    const run = scriptedRunner(calls, (argv) =>
      argv.includes("-q") ? { stdout: "abc123\ndef456\n" } : undefined,
    );
    await composeAdapter.stop(cfg, "RUN1", run);
    expect(calls).toEqual([
      ["docker", "ps", "-q", "--filter", "label=io.harness-studio.run=RUN1"],
      ["docker", "stop", "abc123", "def456"],
    ]);
  });

  test("throws with stderr when the labelled ps fails", async () => {
    const run = scriptedRunner([], () => ({ code: 1, stderr: "daemon down" }));
    await expect(composeAdapter.stop(cfg, "RUN1", run)).rejects.toThrow(/daemon down/);
  });

  test("throws with stderr when stop fails", async () => {
    const run = scriptedRunner([], (argv) =>
      argv.includes("-q") ? { stdout: "abc123\n" } : { code: 1, stderr: "no such container" },
    );
    await expect(composeAdapter.stop(cfg, "RUN1", run)).rejects.toThrow(/no such container/);
  });

  test("rejects a non-slug runId before running anything", async () => {
    const calls: string[][] = [];
    await expect(composeAdapter.stop(cfg, "x --all", recordingRunner(calls))).rejects.toThrow(
      /runId/,
    );
    expect(calls).toHaveLength(0);
  });
});

describe("compose status", () => {
  function psRunner(calls: string[][], stdout: string): Runner {
    return scriptedRunner(calls, () => ({ stdout }));
  }

  test("parses a JSON array and reports running when every service runs", async () => {
    const calls: string[][] = [];
    const stdout = JSON.stringify([
      { Service: "web", State: "running" },
      { Service: "db", State: "running" },
    ]);
    expect(await composeAdapter.status(cfg, psRunner(calls, stdout))).toEqual({
      running: true,
      detail: "web: running, db: running",
    });
    expect(calls).toEqual([[...COMPOSE, "ps", "--format", "json"]]);
  });

  test("parses one object per line and reports not running when one service exited", async () => {
    const stdout = [
      JSON.stringify({ Service: "web", State: "running" }),
      JSON.stringify({ Service: "db", State: "exited" }),
      "",
    ].join("\n");
    expect(await composeAdapter.status(cfg, psRunner([], stdout))).toEqual({
      running: false,
      detail: "web: running, db: exited",
    });
  });

  test("reports no containers for empty output", async () => {
    for (const stdout of ["", "[]", "\n"]) {
      expect(await composeAdapter.status(cfg, psRunner([], stdout))).toEqual({
        running: false,
        detail: "no containers",
      });
    }
  });

  test("reports unparseable output with its first 200 chars", async () => {
    const stdout = `not json ${"x".repeat(300)}`;
    const result = await composeAdapter.status(cfg, psRunner([], stdout));
    expect(result).toEqual({
      running: false,
      detail: `unparseable ps output: ${stdout.slice(0, 200)}`,
    });
  });

  test("reports entries without Service/State as unparseable", async () => {
    const result = await composeAdapter.status(cfg, psRunner([], '[{"Name":"web"}]'));
    expect(result.running).toBe(false);
    expect(result.detail).toMatch(/^unparseable ps output:/);
  });

  test("reports a failing ps with its code and stderr", async () => {
    const run = scriptedRunner([], () => ({ code: 1, stderr: "no such project" }));
    expect(await composeAdapter.status(cfg, run)).toEqual({
      running: false,
      detail: "compose ps failed (code 1): no such project",
    });
  });
});
