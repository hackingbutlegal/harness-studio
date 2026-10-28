import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import type { RunResult, Runner } from "@/lib/evidence/git";
import {
  detectFacts,
  languageDirsOf,
  languagesOf,
  packageManagerOf,
  probeRemote,
  probeTools,
} from "@/lib/onboarding/facts";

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
    rootEntries: [] as string[],
    tracked: new Set<string>(),
    candidates: [],
    orchestration: undefined,
    instructionFile: INSTRUCTION,
    tools: { semgrep: false, just: false },
    originRemote: null,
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

describe("languageDirsOf", () => {
  test("picks the top-level directory with most files, and . for the root", () => {
    const paths = ["src/a.ts", "src/b.ts", "lib/c.ts", "d.py", "e.py", "tools/f.py", "README.md"];
    expect(languageDirsOf(paths, ["TypeScript", "Python"])).toEqual({
      TypeScript: "src",
      Python: ".",
    });
  });

  test("breaks ties by directory name and omits unplaced or unlisted languages", () => {
    const paths = ["b/x.go", "a/y.go", "z.rs"];
    expect(languageDirsOf(paths, ["Go", "Ruby"])).toEqual({ Go: "a" });
  });
});

describe("packageManagerOf", () => {
  test("prefers pnpm, then npm, then yarn, from root entries", () => {
    expect(packageManagerOf(["pnpm-lock.yaml", "package-lock.json"])).toBe("pnpm");
    expect(packageManagerOf(["package-lock.json", "yarn.lock"])).toBe("npm");
    expect(packageManagerOf(["yarn.lock"])).toBe("yarn");
    expect(packageManagerOf([])).toBe("none");
  });
});

describe("probes", () => {
  test("probeTools reports each tool by its exit code and treats a throw as absent", async () => {
    const run: Runner = async (cmd) => {
      if (cmd === "semgrep") throw new Error("spawn failed");
      return { code: 0, stdout: "", stderr: "" };
    };
    expect(await probeTools(run)).toEqual({ semgrep: false, just: true });
  });

  test("probeRemote returns the trimmed URL, or null on failure or an empty answer", async () => {
    const ok: Runner = async () => ({ code: 0, stdout: "u\n", stderr: "" });
    const empty: Runner = async () => ({ code: 0, stdout: "\n", stderr: "" });
    const throws: Runner = async () => {
      throw new Error("spawn failed");
    };
    expect(await probeRemote(dir, ok)).toBe("u");
    expect(await probeRemote(dir, empty)).toBeNull();
    expect(await probeRemote(dir, failingRunner)).toBeNull();
    expect(await probeRemote(dir, throws)).toBeNull();
  });
});

describe("detectFacts", () => {
  test("on an empty repo reports no scripts, no languages, no tools", async () => {
    const facts = await detectFacts(inputFor());
    expect(facts).toEqual({
      packageScripts: {},
      packageManager: "none",
      languages: [],
      languageDirs: {},
      runMethod: "no-runtime",
      instructionFile: INSTRUCTION,
      tools: { semgrep: false, just: false },
      originRemote: null,
      detectedAt: "2026-10-28T00:00:00.000Z",
    });
  });

  test("reads package.json scripts and uses the passed probes and root entries", async () => {
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify({ scripts: { test: "vitest", build: "tsc", broken: 3 } }),
    );
    const facts = await detectFacts(
      inputFor({
        tracked: new Set(["package.json", "src/a.ts"]),
        rootEntries: ["package.json", "pnpm-lock.yaml"],
        tools: { semgrep: false, just: true },
        originRemote: "https://example.com/o/r.git",
      }),
    );
    expect(facts.packageScripts).toEqual({ test: "vitest", build: "tsc" });
    expect(facts.packageManager).toBe("pnpm");
    expect(facts.languages).toEqual(["TypeScript"]);
    expect(facts.languageDirs).toEqual({ TypeScript: "src" });
    expect(facts.originRemote).toBe("https://example.com/o/r.git");
    expect(facts.tools).toEqual({ semgrep: false, just: true });
  });

  test("with tracking unknown (empty set) there are no languages, but the lock file counts", async () => {
    const facts = await detectFacts(inputFor({ rootEntries: ["pnpm-lock.yaml"] }));
    expect(facts.languages).toEqual([]);
    expect(facts.languageDirs).toEqual({});
    expect(facts.packageManager).toBe("pnpm");
  });

  test("an unparseable package.json yields no scripts", async () => {
    await writeFile(join(dir, "package.json"), "{not json");
    const facts = await detectFacts(inputFor());
    expect(facts.packageScripts).toEqual({});
  });

  test("runMethod is the chosen adapter, else the first candidate kind, else no-runtime", async () => {
    const compose = { kind: "compose" as const, path: "compose.yml", tracked: true, note: "" };
    const dev = { kind: "dev-script" as const, path: "dev/up.sh", tracked: true, note: "" };
    const chosen = { adapter: "compose" as const, handle: { file: "compose.yml" } };
    const none = { adapter: "no-runtime" as const, handle: {} };
    const runMethod = async (overrides: Parameters<typeof inputFor>[0]) =>
      (await detectFacts(inputFor(overrides))).runMethod;
    expect(await runMethod({ candidates: [dev, compose], orchestration: chosen })).toBe("compose");
    expect(await runMethod({ candidates: [dev], orchestration: none })).toBe("no-runtime");
    expect(await runMethod({ candidates: [dev] })).toBe("dev-script");
    expect(await runMethod({ candidates: [compose, compose] })).toBe("compose");
    expect(await runMethod({})).toBe("no-runtime");
  });
});
