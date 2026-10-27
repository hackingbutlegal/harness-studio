import { describe, expect, test } from "vitest";

import { defaultRunner, targetRevision, type Runner } from "@/lib/evidence/git";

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
    expect(calls).toEqual([["git", "-C", "/repo", "rev-parse", "HEAD"]]);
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
