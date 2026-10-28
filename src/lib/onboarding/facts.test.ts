import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import type { RunResult, Runner } from "@/lib/evidence/git";
import { detectFacts, languagesOf, packageManagerOf } from "@/lib/onboarding/facts";

const NOW = () => new Date("2026-10-28T00:00:00Z");
const INSTRUCTION = { path: "CLAUDE.md", existed: false };
const FAIL: RunResult = { code: 127, stdout: "", stderr: "not found" };

const failingRunner: Runner = async () => FAIL;

let dir = "";

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "facts-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function inputFor(overrides: Partial<Parameters<typeof detectFacts>[0]> = {}) {
  return {
    repoPath: dir,
    tracked: new Set<string>(),
    candidates: [],
    instructionFile: INSTRUCTION,
    run: failingRunner,
    now: NOW,
    ...overrides,
  };
}

describe("languagesOf", () => {
  test("counts tracked files by extension, top five", () => {
    const paths = ["a.ts", "b.ts", "c.py", "d.go", "e.rs", "f.rb", "g.java", "h.md"];
    expect(languagesOf(paths)).toEqual(["TypeScript", "Go", "Java", "Python", "Ruby"]);
  });

  test("merges extensions of one language and ignores dotfiles and unknown extensions", () => {
    expect(languagesOf(["a.ts", "b.tsx", "c.js", "src/.ts", "notes.txt", "Makefile"])).toEqual([
      "TypeScript",
      "JavaScript",
    ]);
  });

  test("returns nothing for no files", () => {
    expect(languagesOf([])).toEqual([]);
  });
});

describe("packageManagerOf", () => {
  test("prefers pnpm, then npm, then yarn", () => {
    expect(packageManagerOf(new Set(["pnpm-lock.yaml", "package-lock.json"]))).toBe("pnpm");
    expect(packageManagerOf(new Set(["package-lock.json", "yarn.lock"]))).toBe("npm");
    expect(packageManagerOf(new Set(["yarn.lock"]))).toBe("yarn");
    expect(packageManagerOf(new Set([]))).toBe("none");
  });
});

describe("detectFacts", () => {
  test("on an empty repo reports no scripts, no languages, no tools", async () => {
    const facts = await detectFacts(inputFor());
    expect(facts).toEqual({
      packageScripts: {},
      packageManager: "none",
      languages: [],
      runMethod: "no-runtime",
      instructionFile: INSTRUCTION,
      tools: { semgrep: false, just: false },
      originRemote: null,
      detectedAt: "2026-10-28T00:00:00.000Z",
    });
  });

  test("reads package.json scripts and the origin remote", async () => {
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify({ scripts: { test: "vitest", build: "tsc", broken: 3 } }),
    );
    const run: Runner = async (cmd, args) => {
      if (cmd === "git") {
        const ok = args.join(" ") === `-C ${dir} remote get-url origin`;
        return ok ? { code: 0, stdout: "git@github.com:o/r.git\n", stderr: "" } : FAIL;
      }
      return cmd === "just" ? { code: 0, stdout: "just 1.0", stderr: "" } : FAIL;
    };
    const tracked = new Set(["package.json", "pnpm-lock.yaml", "src/a.ts"]);
    const facts = await detectFacts(inputFor({ run, tracked }));
    expect(facts.packageScripts).toEqual({ test: "vitest", build: "tsc" });
    expect(facts.packageManager).toBe("pnpm");
    expect(facts.languages).toEqual(["TypeScript"]);
    expect(facts.originRemote).toBe("git@github.com:o/r.git");
    expect(facts.tools).toEqual({ semgrep: false, just: true });
  });

  test("treats a runner that throws as a missing tool and remote", async () => {
    const run: Runner = async () => {
      throw new Error("spawn failed");
    };
    const facts = await detectFacts(inputFor({ run }));
    expect(facts.tools).toEqual({ semgrep: false, just: false });
    expect(facts.originRemote).toBeNull();
  });

  test("an unparseable package.json yields no scripts", async () => {
    await writeFile(join(dir, "package.json"), "{not json");
    const facts = await detectFacts(inputFor());
    expect(facts.packageScripts).toEqual({});
  });

  test("runMethod is compose for a sole compose file, else the first candidate kind", async () => {
    const compose = { kind: "compose" as const, path: "compose.yml", tracked: true, note: "" };
    const dev = { kind: "dev-script" as const, path: "dev/up.sh", tracked: true, note: "" };
    expect((await detectFacts(inputFor({ candidates: [dev, compose] }))).runMethod).toBe("compose");
    expect((await detectFacts(inputFor({ candidates: [dev] }))).runMethod).toBe("dev-script");
  });
});
