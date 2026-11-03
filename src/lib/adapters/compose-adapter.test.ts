import { mkdir, readFile, rm, stat, symlink } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, test } from "vitest";

import { composeAdapter, createComposeAdapter } from "@/lib/adapters/compose-adapter";
import { newWorldDirs, snapshotDir } from "@/lib/components/test-world-dirs";
import type { TargetConfig } from "@/lib/config/target-config";
import type { RunOptions, RunResult, Runner } from "@/lib/evidence/git";

const cfg: TargetConfig = {
  id: "demo",
  repoPath: "/repo",
  studioPath: "/repo_studio",
  usage: "run-from-studio",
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

function scriptedRunner(
  calls: string[][],
  script: Script = () => undefined,
  optsLog: (RunOptions | undefined)[] = [],
): Runner {
  return async (cmd, args, opts) => {
    const argv = [cmd, ...args];
    calls.push(argv);
    optsLog.push(opts);
    return { ...OK, ...script(argv) };
  };
}

function recordingRunner(calls: string[][]): Runner {
  return scriptedRunner(calls);
}

type WorkWrite = { studioPath: string; rel: string; content: string };

function recordingWriter(): {
  writes: WorkWrite[];
  writeWorkFile: (studioPath: string, rel: string, content: string) => Promise<string>;
} {
  const writes: WorkWrite[] = [];
  return {
    writes,
    writeWorkFile: async (studioPath, rel, content) => {
      writes.push({ studioPath, rel, content });
      return join(studioPath, ".work", rel);
    },
  };
}

const LABELLED_PS = ["docker", "ps", "-q", "--all", "--filter", "label=io.harness-studio.run=RUN1"];

const COMPOSE = ["docker", "compose", "-p", "demo", "-f", "compose.yml"];

describe("compose start", () => {
  test("labels every service via an override file and passes both -f flags to up -d", async () => {
    const calls: string[][] = [];
    const optsLog: (RunOptions | undefined)[] = [];
    const writer = recordingWriter();
    const adapter = createComposeAdapter({ writeWorkFile: writer.writeWorkFile });
    const run = scriptedRunner(
      calls,
      (argv) => (argv.includes("--services") ? { stdout: "web\nworker\n" } : undefined),
      optsLog,
    );

    const result = await adapter.start(cfg, "RUN1", run);

    expect(result).toEqual({ runId: "RUN1", label: "io.harness-studio.run=RUN1" });
    const overridePath = "/repo_studio/.work/compose-override.RUN1.yml";
    expect(writer.writes).toHaveLength(1);
    expect(writer.writes[0]).toMatchObject({
      studioPath: "/repo_studio",
      rel: "compose-override.RUN1.yml",
    });
    const content = writer.writes[0]?.content ?? "";
    expect(content).toContain('"web":');
    expect(content).toContain('"worker":');
    expect(content.match(/"io\.harness-studio\.run": "RUN1"/g)).toHaveLength(2);
    expect(calls).toEqual([
      [...COMPOSE, "config", "--services"],
      [...COMPOSE, "ps", "-q", "--all"],
      [...COMPOSE, "-f", overridePath, "up", "-d"],
    ]);
    expect(optsLog).toEqual([
      { cwd: "/repo", timeoutMs: 60_000 },
      { cwd: "/repo", timeoutMs: 60_000 },
      { cwd: "/repo", timeoutMs: 600_000 },
    ]);
  });

  test("refuses a project that already has containers: no override write, no up", async () => {
    const calls: string[][] = [];
    const writer = recordingWriter();
    const adapter = createComposeAdapter({ writeWorkFile: writer.writeWorkFile });
    const run = scriptedRunner(calls, (argv) => {
      if (argv.includes("--services")) {
        return { stdout: "web\n" };
      }
      return argv.includes("--all") ? { stdout: "abc123\n" } : undefined;
    });

    await expect(adapter.start(cfg, "RUN1", run)).rejects.toThrow(
      'project "demo" already has containers; adopt it (status/readiness only) instead of starting',
    );
    expect(writer.writes).toHaveLength(0);
    expect(calls.some((argv) => argv.includes("up"))).toBe(false);
  });

  test("throws with stderr when the existing-project check fails", async () => {
    const writer = recordingWriter();
    const adapter = createComposeAdapter({ writeWorkFile: writer.writeWorkFile });
    const run = scriptedRunner([], (argv) =>
      argv.includes("--all") ? { code: 1, stderr: "daemon down" } : { stdout: "web\n" },
    );
    await expect(adapter.start(cfg, "RUN1", run)).rejects.toThrow(/ps -q --all.*daemon down/s);
    expect(writer.writes).toHaveLength(0);
  });

  test("a failing config --services throws with step, code and stderr; up never runs", async () => {
    const calls: string[][] = [];
    const writer = recordingWriter();
    const adapter = createComposeAdapter({ writeWorkFile: writer.writeWorkFile });
    const run = scriptedRunner(calls, () => ({ code: 15, stderr: "bad compose file" }));

    await expect(adapter.start(cfg, "RUN1", run)).rejects.toThrow(
      /config --services.*15.*bad compose file/s,
    );
    expect(calls.some((argv) => argv.includes("up"))).toBe(false);
    expect(writer.writes).toHaveLength(0);
  });

  test("throws with code and stderr when up -d fails", async () => {
    const calls: string[][] = [];
    const adapter = createComposeAdapter({ writeWorkFile: recordingWriter().writeWorkFile });
    const run = scriptedRunner(calls, (argv) => {
      if (argv.includes("--services")) {
        return { stdout: "web\n" };
      }
      return argv.includes("up") ? { code: 1, stderr: "port in use" } : undefined;
    });

    await expect(adapter.start(cfg, "RUN1", run)).rejects.toThrow(/up -d.*1.*port in use/s);
  });

  test("throws when config --services lists no services", async () => {
    const adapter = createComposeAdapter({ writeWorkFile: recordingWriter().writeWorkFile });
    await expect(adapter.start(cfg, "RUN1", recordingRunner([]))).rejects.toThrow(/no services/);
  });
});

describe("compose start preconditions", () => {
  test.each(["../etc", "a b", "", "-x", "a".repeat(65)])(
    "rejects non-slug runId %j before running anything",
    async (runId) => {
      const calls: string[][] = [];
      const writer = recordingWriter();
      const adapter = createComposeAdapter({ writeWorkFile: writer.writeWorkFile });
      await expect(adapter.start(cfg, runId, recordingRunner(calls))).rejects.toThrow(/runId/);
      expect(calls).toHaveLength(0);
      expect(writer.writes).toHaveLength(0);
    },
  );

  test.each(["file", "project"])("throws naming the missing handle key %s", async (key) => {
    const handle = { file: "compose.yml", project: "demo", [key]: "" };
    const broken = { ...cfg, orchestration: { adapter: "compose" as const, handle } };
    const adapter = createComposeAdapter({ writeWorkFile: recordingWriter().writeWorkFile });
    await expect(adapter.start(broken, "RUN1", recordingRunner([]))).rejects.toThrow(
      new RegExp(`"${key}".*"demo"`),
    );
  });

  test("throws naming the key when handle.file is absent", async () => {
    const handle = { project: "demo" };
    const broken = { ...cfg, orchestration: { adapter: "compose" as const, handle } };
    await expect(composeAdapter.status(broken, recordingRunner([]))).rejects.toThrow(/"file"/);
  });

  test("uses the configured container engine and the repo as cwd", async () => {
    const seen: { cmd: string; cwd: string | undefined }[] = [];
    const run: Runner = async (cmd, args, opts) => {
      seen.push({ cmd, cwd: opts?.cwd });
      return { ...OK, stdout: args.includes("--services") ? "web\n" : "" };
    };
    const adapter = createComposeAdapter({ writeWorkFile: recordingWriter().writeWorkFile });
    await adapter.start({ ...cfg, containerEngine: "podman" }, "RUN1", run);
    expect(seen).toEqual([
      { cmd: "podman", cwd: "/repo" },
      { cmd: "podman", cwd: "/repo" },
      { cmd: "podman", cwd: "/repo" },
    ]);
  });
});

describe("compose start on disk", () => {
  const servicesRunner = (calls: string[][]): Runner =>
    scriptedRunner(calls, (argv) =>
      argv.includes("--services") ? { stdout: "web\n" } : undefined,
    );

  test("writes the override under <studio>/.work and leaves the repo byte-identical", async () => {
    const world = await newWorldDirs("compose-start");
    await mkdir(join(world.repo, "src"));
    const before = await snapshotDir(world.repo);
    const onDisk = { ...cfg, repoPath: world.repo, studioPath: world.studio };
    const calls: string[][] = [];

    await composeAdapter.start(onDisk, "RUN1", servicesRunner(calls));

    const overridePath = join(world.studio, ".work", "compose-override.RUN1.yml");
    expect(await readFile(overridePath, "utf8")).toContain('"io.harness-studio.run": "RUN1"');
    expect(calls.at(-1)).toEqual([...COMPOSE, "-f", overridePath, "up", "-d"]);
    expect(await snapshotDir(world.repo)).toEqual(before);
    await expect(stat(join(world.repo, ".work"))).rejects.toThrow();
    await rm(world.root, { recursive: true, force: true });
  });

  test("refuses a symlinked <studio>/.work before up and writes nothing through it", async () => {
    const world = await newWorldDirs("compose-start");
    const outside = join(world.root, "outside");
    await mkdir(outside);
    await symlink(outside, join(world.studio, ".work"));
    const onDisk = { ...cfg, repoPath: world.repo, studioPath: world.studio };
    const calls: string[][] = [];

    await expect(composeAdapter.start(onDisk, "RUN1", servicesRunner(calls))).rejects.toThrow(
      /symlink/,
    );

    expect(calls.some((argv) => argv.includes("up"))).toBe(false);
    await expect(stat(join(outside, "compose-override.RUN1.yml"))).rejects.toThrow();
    await rm(world.root, { recursive: true, force: true });
  });
});

const RUN_IDS = ["abc123", "def456"];

/** Answers the labelled ps with the run's container ids; every other call succeeds silently. */
function labelledIdsRunner(calls: string[][]): Runner {
  return scriptedRunner(calls, (argv) =>
    argv.join("\0") === LABELLED_PS.join("\0") ? { stdout: `${RUN_IDS.join("\n")}\n` } : undefined,
  );
}

function isLabelFilteredOrOnRunIds(argv: string[]): boolean {
  const labelFiltered =
    argv.includes("--filter") && argv.includes("label=io.harness-studio.run=RUN1");
  const verb = argv[1];
  const onRunIds =
    (verb === "stop" || verb === "rm") && argv.slice(2).join("\0") === RUN_IDS.join("\0");
  return labelFiltered || onRunIds;
}

describe("compose stop", () => {
  test("compose stop filters by the run label only", async () => {
    const calls: string[][] = [];
    await composeAdapter.stop(cfg, "RUN1", labelledIdsRunner(calls));
    expect(calls.length).toBeGreaterThan(1);
    expect(calls.every(isLabelFilteredOrOnRunIds)).toBe(true);
  });

  test("compose stop never issues a bare 'compose down' without the label filter", async () => {
    const calls: string[][] = [];
    await composeAdapter.stop(cfg, "RUN1", labelledIdsRunner(calls));
    expect(calls.some((a) => a.includes("down") || a.includes("compose"))).toBe(false);
    expect(calls.every(isLabelFilteredOrOnRunIds)).toBe(true);
  });

  test("issues only the labelled ps, and neither stop nor rm, when nothing matches", async () => {
    const calls: string[][] = [];
    await composeAdapter.stop(cfg, "RUN1", recordingRunner(calls));
    expect(calls).toEqual([LABELLED_PS]);
  });

  test("stops then removes exactly the containers carrying the run label", async () => {
    const calls: string[][] = [];
    const optsLog: (RunOptions | undefined)[] = [];
    const run = scriptedRunner(
      calls,
      (argv) => (argv.includes("-q") ? { stdout: "abc123\ndef456\n" } : undefined),
      optsLog,
    );
    await composeAdapter.stop(cfg, "RUN1", run);
    expect(calls).toEqual([
      LABELLED_PS,
      ["docker", "stop", "abc123", "def456"],
      ["docker", "rm", "abc123", "def456"],
    ]);
    expect(optsLog).toEqual([
      { cwd: "/repo", timeoutMs: 60_000 },
      { cwd: "/repo", timeoutMs: 120_000 },
      { cwd: "/repo", timeoutMs: 60_000 },
    ]);
  });

  test("throws with stderr when rm fails", async () => {
    const run = scriptedRunner([], (argv) => {
      if (argv.includes("-q")) {
        return { stdout: "abc123\n" };
      }
      return argv.includes("rm") ? { code: 1, stderr: "removal in progress" } : undefined;
    });
    await expect(composeAdapter.stop(cfg, "RUN1", run)).rejects.toThrow(/rm.*removal in progress/s);
  });

  test("after stop removes the run's containers, a new start passes the adopt guard", async () => {
    const containers = new Set(["abc123", "def456"]);
    const calls: string[][] = [];
    const run = scriptedRunner(calls, (argv) => {
      if (argv.includes("--services")) {
        return { stdout: "web\n" };
      }
      if (argv.includes("-q")) {
        return { stdout: [...containers].join("\n") };
      }
      if (argv[1] === "rm") {
        argv.slice(2).forEach((id) => containers.delete(id));
      }
      return undefined;
    });
    const adapter = createComposeAdapter({ writeWorkFile: recordingWriter().writeWorkFile });

    await adapter.stop(cfg, "RUN1", run);
    expect(containers.size).toBe(0);
    await expect(adapter.start(cfg, "RUN2", run)).resolves.toEqual({
      runId: "RUN2",
      label: "io.harness-studio.run=RUN2",
    });
    expect(calls.at(-1)).toContain("up");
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
  function psRunner(
    calls: string[][],
    stdout: string,
    optsLog: (RunOptions | undefined)[] = [],
  ): Runner {
    return scriptedRunner(calls, () => ({ stdout }), optsLog);
  }

  test("parses a JSON array and reports running when every service runs", async () => {
    const calls: string[][] = [];
    const optsLog: (RunOptions | undefined)[] = [];
    const stdout = JSON.stringify([
      { Service: "web", State: "running" },
      { Service: "db", State: "running" },
    ]);
    expect(await composeAdapter.status(cfg, psRunner(calls, stdout, optsLog))).toEqual({
      running: true,
      detail: "web: running, db: running",
    });
    expect(calls).toEqual([[...COMPOSE, "ps", "--all", "--format", "json"]]);
    expect(optsLog).toEqual([{ cwd: "/repo", timeoutMs: 60_000 }]);
  });

  test("lists stopped containers via --all; an exited service is not running", async () => {
    const calls: string[][] = [];
    const stdout = [
      JSON.stringify({ Service: "web", State: "running" }),
      JSON.stringify({ Service: "db", State: "exited" }),
      "",
    ].join("\n");
    expect(await composeAdapter.status(cfg, psRunner(calls, stdout))).toEqual({
      running: false,
      detail: "web: running, db: exited",
    });
    expect(calls).toEqual([[...COMPOSE, "ps", "--all", "--format", "json"]]);
  });

  test("shows health in detail and treats an unhealthy container as not running", async () => {
    const stdout = JSON.stringify([
      { Service: "web", State: "running", Health: "unhealthy" },
      { Service: "db", State: "running", Health: "healthy" },
      { Service: "cache", State: "running", Health: "" },
    ]);
    expect(await composeAdapter.status(cfg, psRunner([], stdout))).toEqual({
      running: false,
      detail: "web: running (unhealthy), db: running (healthy), cache: running",
    });
  });
});

describe("compose status health", () => {
  const psRunner = (calls: string[][], stdout: string): Runner =>
    scriptedRunner(calls, () => ({ stdout }));

  test("a null Health (no healthcheck) is treated as absent", async () => {
    const stdout = JSON.stringify([
      { Service: "web", State: "running", Health: null },
      { Service: "db", State: "running" },
    ]);
    expect(await composeAdapter.status(cfg, psRunner([], stdout))).toEqual({
      running: true,
      detail: "web: running, db: running",
    });
  });

  test("a healthy or starting container still counts as running", async () => {
    const stdout = JSON.stringify([
      { Service: "web", State: "running", Health: "healthy" },
      { Service: "db", State: "running", Health: "starting" },
    ]);
    expect((await composeAdapter.status(cfg, psRunner([], stdout))).running).toBe(true);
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
