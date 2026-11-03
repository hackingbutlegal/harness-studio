import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, test } from "vitest";

import { defaultRunner, targetEnv, targetRevision, type Runner } from "@/lib/evidence/git";

const SHA = "0123456789abcdef0123456789abcdef01234567";

function fakeRunner(result: { code: number; stdout: string; stderr?: string }): {
  run: Runner;
  calls: string[][];
} {
  const calls: string[][] = [];
  const run: Runner = async (cmd, args) => {
    calls.push([cmd, ...args]);
    return { stderr: "", ...result };
  };
  return { run, calls };
}

describe("targetRevision", () => {
  test("returns the trimmed SHA from git rev-parse HEAD", async () => {
    const { run, calls } = fakeRunner({ code: 0, stdout: `${SHA}\n` });
    expect(await targetRevision("/repo", run)).toBe(SHA);
    expect(calls).toEqual([
      ["git", "-C", "/repo", "-c", "core.fsmonitor=false", "rev-parse", "HEAD"],
    ]);
  });

  test("returns 'unknown' when git exits non-zero", async () => {
    const { run } = fakeRunner({ code: 128, stdout: "", stderr: "not a repo" });
    expect(await targetRevision("/no/repo", run)).toBe("unknown");
  });

  test("returns 'unknown' when stdout is not a SHA", async () => {
    const { run } = fakeRunner({ code: 0, stdout: "HEAD\n" });
    expect(await targetRevision("/repo", run)).toBe("unknown");
  });

  test("returns 'unknown' when the runner rejects", async () => {
    const run: Runner = async () => {
      throw new Error("boom");
    };
    expect(await targetRevision("/repo", run)).toBe("unknown");
  });
});

describe("defaultRunner", () => {
  test("resolves with a non-zero code for a missing binary", async () => {
    const result = await defaultRunner("definitely-not-a-real-binary-xyz", []);
    expect(result.code).not.toBe(0);
    expect(result.stderr).not.toBe("");
  });

  test("captures stdout and a zero exit code", async () => {
    const result = await defaultRunner(process.execPath, ["-e", "process.stdout.write('ok')"]);
    expect(result).toEqual({ code: 0, stdout: "ok", stderr: "" });
  });

  test("resolves with the child's non-zero exit code", async () => {
    const result = await defaultRunner(process.execPath, ["-e", "process.exit(3)"]);
    expect(result.code).toBe(3);
  });

  test("kills a process that exceeds timeoutMs", async () => {
    const result = await defaultRunner(process.execPath, ["-e", "setTimeout(()=>{},10000)"], {
      timeoutMs: 200,
    });
    expect(result.code).not.toBe(0);
  });
});

describe("targetEnv", () => {
  test("drops what Next.js and pnpm set for the app and keeps the rest", () => {
    const env = targetEnv({
      NODE_ENV: "production",
      PORT: "3000",
      INIT_CWD: "/app",
      NEXT_RUNTIME: "nodejs",
      __NEXT_PRIVATE_ORIGIN: "x",
      npm_config_user_agent: "pnpm",
      PNPM_SCRIPT_SRC_DIR: "/app",
      PATH: "/usr/bin",
      HOME: "/home/me",
      NODE_OPTIONS: "--max-old-space-size=4096",
    });
    expect(env).toEqual({
      PATH: "/usr/bin",
      HOME: "/home/me",
      NODE_OPTIONS: "--max-old-space-size=4096",
    });
  });
});

describe("defaultRunner environment", () => {
  test("a target command does not see the app's NODE_ENV", async () => {
    const env = process.env as Record<string, string | undefined>;
    const before = env["NODE_ENV"];
    env["NODE_ENV"] = "production";
    try {
      const script = "process.stdout.write(String(process.env.NODE_ENV) + ':' + process.env.PATH)";
      const result = await defaultRunner(process.execPath, ["-e", script]);
      expect(result.code).toBe(0);
      expect(result.stdout).toBe(`undefined:${process.env["PATH"]}`);
    } finally {
      env["NODE_ENV"] = before;
    }
  });
});

describe("defaultRunner timeouts", () => {
  test("a child that traps SIGTERM is killed and reported as code 124", async () => {
    const script = "process.on('SIGTERM',()=>{});setTimeout(()=>{},10000)";
    const started = Date.now();
    const result = await defaultRunner(process.execPath, ["-e", script], { timeoutMs: 200 });
    expect(result.code).toBe(124);
    expect(result.stderr).toContain("timed out after 200ms");
    expect(Date.now() - started).toBeLessThan(2000);
  });

  test("keeps the child's stderr and appends the timeout note", async () => {
    const script = "console.error('partial');setTimeout(()=>{},10000)";
    const result = await defaultRunner(process.execPath, ["-e", script], { timeoutMs: 2000 });
    expect(result.code).toBe(124);
    expect(result.stderr).toContain("partial");
    expect(result.stderr).toContain("[runner] timed out");
  });
});

describe("targetRevision with the real runner", () => {
  test("returns the SHA of a fresh commit and 'unknown' for a missing repo", async () => {
    const dir = await mkdtemp(join(tmpdir(), "hs-git-"));
    try {
      const git = (...args: string[]) => defaultRunner("git", ["-C", dir, ...args]);
      expect((await git("init", "-q")).code).toBe(0);
      const commit = await git(
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.com",
        "-c",
        "commit.gpgsign=false",
        "-c",
        "core.hooksPath=/dev/null",
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "init",
      );
      expect(commit.code).toBe(0);
      expect(await targetRevision(dir)).toMatch(/^[0-9a-f]{40}$/);
      expect(await targetRevision(join(dir, "missing"))).toBe("unknown");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
