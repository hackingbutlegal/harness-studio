import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, test } from "vitest";

import type { RunResult, Runner } from "@/lib/evidence/git";
import { generatedMarker } from "@/lib/generation/header";
import { detectTarget } from "@/lib/onboarding/detect";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "__fixtures__");

function fixture(name: string): string {
  return join(FIXTURES, name);
}

const TRACKED_FIXTURE_FILES = ["docker-compose.yml", "README.md", ".claude/CLAUDE.md"];
const LS_FILES_TAIL = ["-c", "core.fsmonitor=false", "ls-files", "-z"];

interface FakeOptions {
  repo?: string;
  tracked?: string[];
  gitCode?: number;
  docker?: number;
  podman?: number;
}

const UNEXPECTED: RunResult = { code: 127, stdout: "", stderr: "unexpected command" };

function isExactLsFiles(args: string[], repo: string | undefined): boolean {
  const target = args[1] ?? "";
  const repoMatches = repo === undefined ? target.startsWith(`${FIXTURES}${sep}`) : target === repo;
  return args[0] === "-C" && repoMatches && args.slice(2).join("\0") === LS_FILES_TAIL.join("\0");
}

/**
 * Answers only the exact invocations detection is allowed to make. With no
 * `repo`, the ls-files target must be a committed fixture directory.
 */
function lsFilesResult(tracked: string[], gitCode: number): RunResult {
  if (gitCode !== 0) {
    return { code: gitCode, stdout: "", stderr: "fatal: not a git repository\nsecond line" };
  }
  return { code: 0, stdout: tracked.map((path) => `${path}\0`).join(""), stderr: "" };
}

function fakeRunner(options: FakeOptions = {}): Runner {
  const { repo, tracked = TRACKED_FIXTURE_FILES, gitCode = 0, docker = 0, podman = 1 } = options;
  const engineCodes = new Map([
    ["docker", docker],
    ["podman", podman],
  ]);
  return async (cmd, args): Promise<RunResult> => {
    if (cmd === "git") {
      return isExactLsFiles(args, repo) ? lsFilesResult(tracked, gitCode) : UNEXPECTED;
    }
    const code = engineCodes.get(cmd);
    const isVersionProbe = args.length === 1 && args[0] === "--version";
    return code !== undefined && isVersionProbe ? { code, stdout: cmd, stderr: "" } : UNEXPECTED;
  };
}

const fakeGitRunner = fakeRunner();

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

async function writeFiles(root: string, files: Record<string, string>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, content);
  }
}

async function tempRepo(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "detect-"));
  tempDirs.push(root);
  await writeFiles(root, files);
  return root;
}

/** Creates `<parent>/repo` with `repoFiles`, next to `outsideFiles` in `<parent>`. */
async function repoWithOutside(
  repoFiles: Record<string, string>,
  outsideFiles: Record<string, string>,
): Promise<{ parent: string; repo: string }> {
  const parent = await tempRepo(outsideFiles);
  const repo = join(parent, "repo");
  await mkdir(repo);
  await writeFiles(repo, repoFiles);
  return { parent, repo };
}

async function detectTemp(repo: string, options: FakeOptions = {}) {
  return detectTarget(repo, fakeRunner({ ...options, repo }));
}

describe("detectTarget: run-method candidates", () => {
  test("two compose files yield an ambiguity, not a silent pick", async () => {
    const d = await detectTarget(fixture("two-compose"), fakeGitRunner);
    expect(d.ambiguities.some((a) => a.includes("compose"))).toBe(true);
    expect(d.orchestration).toBeUndefined();
  });

  test("the compose ambiguity lists both files", async () => {
    const d = await detectTarget(fixture("two-compose"), fakeGitRunner);
    const line = d.ambiguities.find((a) => a.startsWith("multiple compose files"));
    expect(line).toContain("docker-compose.yml");
    expect(line).toContain("dev/selfhost/docker/docker-compose.yml");
  });

  test("an untracked compose candidate is flagged tracked:false", async () => {
    const d = await detectTarget(fixture("two-compose"), fakeGitRunner);
    const nested = d.candidates.find((c) => c.path.includes("selfhost"));
    expect(nested?.tracked).toBe(false);
    expect(nested?.note).toContain("untracked");
    expect(d.candidates.find((c) => c.path === "docker-compose.yml")?.tracked).toBe(true);
  });

  test("a single tracked compose file becomes the compose orchestration", async () => {
    const repo = await tempRepo({ "deploy/compose.yaml": "# only stack\n" });
    const d = await detectTemp(repo, { tracked: ["deploy/compose.yaml"] });
    expect(d.orchestration?.adapter).toBe("compose");
    expect(d.orchestration?.handle).toEqual({ file: "deploy/compose.yaml", project: "deploy" });
    expect(d.ambiguities.filter((a) => a.includes("compose"))).toEqual([
      'compose project name "deploy" is a guess (compose default; a top-level name: key ' +
        "overrides it); confirm",
    ]);
  });
});

describe("detectTarget: compose project name", () => {
  test("a root compose file's project is the normalized repo directory name", async () => {
    const parent = await tempRepo({});
    const repo = join(parent, "My App.v2");
    await writeFiles(repo, { "compose.yml": "# x\n" });
    const d = await detectTemp(repo, { tracked: ["compose.yml"] });
    expect(d.orchestration?.handle["project"]).toBe("my-app-v2");
    expect(d.ambiguities).toContain(
      'compose project name "my-app-v2" is a guess (compose default; a top-level name: key ' +
        "overrides it); confirm",
    );
  });

  test("a project name is trimmed to start with a letter or digit", async () => {
    const repo = await tempRepo({ "_.stack/compose.yml": "# x\n" });
    const d = await detectTemp(repo, { tracked: ["_.stack/compose.yml"] });
    expect(d.orchestration?.handle["project"]).toBe("stack");
  });

  test("a directory name with no usable characters leaves the project for the user", async () => {
    const repo = await tempRepo({ "__/compose.yml": "# x\n" });
    const d = await detectTemp(repo, { tracked: ["__/compose.yml"] });
    expect(d.orchestration?.handle).toEqual({ file: "__/compose.yml" });
    expect(d.ambiguities).toContain(
      'no compose project name can be derived from directory "__"; set ' +
        "orchestration.handle.project",
    );
  });

  test("choosing compose over other run methods says so", async () => {
    const repo = await tempRepo({ "compose.yml": "# x\n", "dev/start.sh": "# y\n" });
    const d = await detectTemp(repo, { tracked: ["compose.yml", "dev/start.sh"] });
    expect(d.orchestration?.adapter).toBe("compose");
    expect(d.ambiguities).toContain(
      "chose compose compose.yml; other run methods found: dev-script dev/start.sh; confirm",
    );
  });

  test("other run methods from one file are listed once", async () => {
    const pkg = JSON.stringify({ scripts: { dev: "vite", start: "node ." } });
    const repo = await tempRepo({ "compose.yml": "# x\n", "package.json": pkg });
    const d = await detectTemp(repo, { tracked: ["compose.yml", "package.json"] });
    expect(d.ambiguities).toContain(
      "chose compose compose.yml; other run methods found: package-task package.json; confirm",
    );
  });
});

describe("detectTarget: run-method candidates, continued", () => {
  test("a sole untracked compose file is used but flagged for confirmation", async () => {
    const repo = await tempRepo({ "compose.yml": "# local only\n" });
    const d = await detectTemp(repo, { tracked: [] });
    expect(d.orchestration?.handle["file"]).toBe("compose.yml");
    expect(d.ambiguities).toContain(
      "compose file compose.yml is untracked; confirm it is the intended run method",
    );
  });

  test("an empty repo yields the no-runtime candidate and adapter", async () => {
    const repo = await tempRepo({});
    const d = await detectTemp(repo);
    expect(d.candidates).toHaveLength(1);
    expect(d.candidates[0]).toMatchObject({ kind: "no-runtime", path: "", tracked: false });
    expect(d.orchestration).toEqual({ adapter: "no-runtime", handle: {} });
  });

  test("a lone non-compose run candidate is named but not picked", async () => {
    const repo = await tempRepo({ Dockerfile: "# image\nFROM scratch\n" });
    const d = await detectTemp(repo, { tracked: ["Dockerfile"] });
    expect(d.orchestration).toBeUndefined();
    expect(d.ambiguities.some((a) => a.includes("Dockerfile") && a.includes("no adapter"))).toBe(
      true,
    );
  });

  test("several candidates of one kind produce one ambiguity for that kind", async () => {
    const repo = await tempRepo({
      Dockerfile: "# a\n",
      "web.Dockerfile": "# b\n",
      "dev/start.sh": "# c\n",
      "dev/helper.sh": "# not a run script\n",
    });
    const d = await detectTemp(repo);
    const kinds = d.candidates.map((c) => c.kind);
    expect(kinds.filter((k) => k === "dockerfile")).toHaveLength(2);
    expect(kinds.filter((k) => k === "dev-script")).toHaveLength(1);
    expect(d.ambiguities.filter((a) => a.startsWith("multiple Dockerfiles"))).toHaveLength(1);
  });

  test("package.json scripts and Makefile targets become task candidates", async () => {
    const pkg = { scripts: { dev: "next dev", build: "next build", start: "next start" } };
    const repo = await tempRepo({
      "package.json": JSON.stringify(pkg),
      Makefile: "# targets\nup:\n\tdocker compose up\nVAR := 1\nclean:\n\trm -f x\n",
    });
    const d = await detectTemp(repo);
    const tasks = d.candidates.filter((c) => c.kind === "package-task").map((c) => c.note);
    expect(tasks).toHaveLength(2);
    expect(tasks.some((n) => n.includes("dev") && n.includes("next dev"))).toBe(true);
    const make = d.candidates.filter((c) => c.kind === "makefile-task");
    expect(make.map((c) => c.note.includes("up"))).toEqual([true]);
  });
});

describe("detectTarget: repo walk", () => {
  test("skips .git, node_modules and .work", async () => {
    const repo = await tempRepo({
      ".git/compose.yml": "# x\n",
      "node_modules/pkg/compose.yml": "# x\n",
      ".work/compose.yml": "# x\n",
    });
    const d = await detectTemp(repo);
    expect(d.candidates.map((c) => c.kind)).toEqual(["no-runtime"]);
  });

  test("skips nested checkouts: worktrees, submodules and vendored clones", async () => {
    const repo = await tempRepo({
      "package.json": '{"scripts":{"dev":"next dev"}}\n',
      ".claude/worktrees/task-1/.git": "gitdir: /elsewhere\n",
      ".claude/worktrees/task-1/package.json": '{"scripts":{"dev":"next dev"}}\n',
      ".claude/worktrees/task-1/compose.yml": "# in a worktree\n",
      "vendor/lib/.git/HEAD": "ref: refs/heads/main\n",
      "vendor/lib/compose.yml": "# vendored clone\n",
    });
    const d = await detectTemp(repo);
    expect(d.candidates.map((c) => c.path)).toEqual(["package.json"]);
  });

  test("finds compose files at depth 4 but not depth 5", async () => {
    const repo = await tempRepo({
      "a/b/c/d/compose.yml": "# depth 4\n",
      "a/b/c/d/e/compose.yml": "# depth 5\n",
    });
    const d = await detectTemp(repo);
    expect(d.candidates.map((c) => c.path)).toEqual(["a/b/c/d/compose.yml"]);
  });

  const cannotLock = process.platform === "win32" || process.getuid?.() === 0;
  test.skipIf(cannotLock)("an unreadable directory is skipped and reported", async () => {
    const repo = await tempRepo({ "compose.yml": "# x\n", "locked/compose.yml": "# y\n" });
    const locked = join(repo, "locked");
    await chmod(locked, 0o000);
    try {
      const d = await detectTemp(repo, { tracked: ["compose.yml"] });
      expect(d.candidates.map((c) => c.path)).toEqual(["compose.yml"]);
      expect(d.ambiguities).toContain("could not read locked: EACCES");
    } finally {
      await chmod(locked, 0o755);
    }
  });
});

describe("detectTarget: git and engine", () => {
  test("a failing ls-files marks every candidate untracked and says why", async () => {
    const d = await detectTarget(fixture("two-compose"), fakeRunner({ gitCode: 128 }));
    expect(d.candidates.every((c) => !c.tracked)).toBe(true);
    expect(d.ambiguities).toContain(
      "git ls-files failed (code 128: fatal: not a git repository); tracked status unknown",
    );
  });

  test("uses docker when only docker is available", async () => {
    const d = await detectTarget(fixture("two-compose"), fakeGitRunner);
    expect(d.containerEngine).toBe("docker");
  });

  test("prefers podman when both engines exit 0", async () => {
    const d = await detectTarget(fixture("two-compose"), fakeRunner({ podman: 0 }));
    expect(d.containerEngine).toBe("podman");
  });

  test("records an ambiguity when no container engine is found", async () => {
    const d = await detectTarget(fixture("two-compose"), fakeRunner({ docker: 1 }));
    expect(d.containerEngine).toBeUndefined();
    expect(d.ambiguities).toContain("no container engine found");
  });
});

describe("detectTarget: instruction file", () => {
  test("detects .claude/CLAUDE.md as the instruction file", async () => {
    const d = await detectTarget(fixture("claude-dir"), fakeGitRunner);
    expect(d.agentInstructionFile).toBe(".claude/CLAUDE.md");
  });

  test("resolves @imports and reports unresolved ones", async () => {
    const d = await detectTarget(fixture("claude-dir"), fakeGitRunner);
    expect(d.instructionImports).toEqual(["README.md"]);
    expect(d.ambiguities).toContain("unresolved @import: @missing/file.md");
  });

  test("drops sentence punctuation after an @import and names a package-like one", async () => {
    const repo = await tempRepo({
      "CLAUDE.md": "Read @docs/a.md, then @docs/b.md.\nDeps: @solana/kit, @stellar/stellar-sdk.\n",
      "docs/a.md": "# a\n",
      "docs/b.md": "# b\n",
    });
    const d = await detectTemp(repo);
    expect(d.instructionImports).toEqual(["docs/a.md", "docs/b.md"]);
    expect(d.ambiguities.filter((a) => a.startsWith("unresolved"))).toEqual([
      "unresolved @import: @solana/kit (looks like a package name; Claude Code reads an " +
        "@path in prose as an import, so write it in backticks)",
      "unresolved @import: @stellar/stellar-sdk (looks like a package name; Claude Code reads " +
        "an @path in prose as an import, so write it in backticks)",
    ]);
  });

  test("ignores @ tokens inside code spans and fenced blocks", async () => {
    const repo = await tempRepo({
      "CLAUDE.md":
        "Use `@solana/kit` here.\n```\n@fenced/one\nnpm i @fenced/two\n```\n@docs/real.md\n",
      "docs/real.md": "# r\n",
    });
    const d = await detectTemp(repo);
    expect(d.instructionImports).toEqual(["docs/real.md"]);
    expect(d.ambiguities.filter((a) => a.startsWith("unresolved"))).toEqual([]);
  });

  test("keeps the first instruction file and lists the others", async () => {
    const repo = await tempRepo({ "CLAUDE.md": "# a\n", "AGENTS.md": "# b\n" });
    const d = await detectTemp(repo);
    expect(d.agentInstructionFile).toBe("CLAUDE.md");
    expect(d.ambiguities).toContain(
      "multiple agent instruction files: using CLAUDE.md; also found AGENTS.md",
    );
  });
});

describe("detectTarget: instruction file containment", () => {
  test("an @import of an existing file outside the repo is unresolved", async () => {
    const { repo } = await repoWithOutside(
      { "AGENTS.md": "# agents\n@../outside.md\n" },
      { "outside.md": "# secret\n" },
    );
    const d = await detectTemp(repo);
    expect(d.agentInstructionFile).toBe("AGENTS.md");
    expect(d.instructionImports).toEqual([]);
    expect(d.ambiguities).toContain("unresolved @import: @../outside.md");
  });

  test("an absolute @import of an existing outside file is unresolved", async () => {
    const parent = await tempRepo({ "outside.md": "# secret\n" });
    const repo = join(parent, "repo");
    await writeFiles(repo, { "AGENTS.md": `@${join(parent, "outside.md")}\n` });
    const d = await detectTemp(repo);
    expect(d.instructionImports).toEqual([]);
    expect(d.ambiguities).toContain(`unresolved @import: @${join(parent, "outside.md")}`);
  });

  test("imports are repo-relative even when repoPath is reached through a symlink", async () => {
    const parent = await tempRepo({});
    const realRepo = await realpath(await mkdtemp(join(parent, "real-")));
    const agents = `@${join(realRepo, "README.md")}\n@README.md\n`;
    await writeFiles(realRepo, { "README.md": "# r\n", "AGENTS.md": agents });
    const linked = join(parent, "linked");
    await symlink(realRepo, linked);
    const d = await detectTemp(linked);
    expect(d.instructionImports).toEqual(["README.md"]);
  });

  test("a symlinked instruction file is not read and is reported", async () => {
    const { parent, repo } = await repoWithOutside({}, { "secret.md": "@leaked.md\n" });
    await symlink(join(parent, "secret.md"), join(repo, "CLAUDE.md"));
    const d = await detectTemp(repo);
    expect(d.agentInstructionFile).toBeUndefined();
    expect(d.instructionImports).toBeUndefined();
    expect(d.ambiguities).toContain("instruction file CLAUDE.md is a symlink; refusing to read it");
    expect(d.ambiguities.some((a) => a.includes("leaked.md"))).toBe(false);
  });

  test("an instruction file under a symlinked .claude/ outside the repo is refused", async () => {
    const { parent, repo } = await repoWithOutside({}, { "outdir/CLAUDE.md": "@leaked.md\n" });
    await symlink(join(parent, "outdir"), join(repo, ".claude"));
    const d = await detectTemp(repo);
    expect(d.agentInstructionFile).toBeUndefined();
    expect(d.ambiguities).toContain(
      "instruction file .claude/CLAUDE.md is outside the repo; refusing to read it",
    );
    expect(d.ambiguities.some((a) => a.includes("leaked.md"))).toBe(false);
  });

  test("an @import whose target is a symlink to an outside file is unresolved", async () => {
    const { parent, repo } = await repoWithOutside(
      { "AGENTS.md": "@docs/x.md\n" },
      { "outside.md": "# secret\n" },
    );
    await mkdir(join(repo, "docs"));
    await symlink(join(parent, "outside.md"), join(repo, "docs/x.md"));
    const d = await detectTemp(repo);
    expect(d.instructionImports).toEqual([]);
    expect(d.ambiguities).toContain("unresolved @import: @docs/x.md");
  });

  test("an @import through a symlinked directory to outside is unresolved", async () => {
    const { parent, repo } = await repoWithOutside(
      { "AGENTS.md": "@docs/x.md\n" },
      { "outdir/x.md": "# secret\n" },
    );
    await symlink(join(parent, "outdir"), join(repo, "docs"));
    const d = await detectTemp(repo);
    expect(d.instructionImports).toEqual([]);
    expect(d.ambiguities).toContain("unresolved @import: @docs/x.md");
  });

  test("without an instruction file, CLAUDE.md is proposed and flagged as new", async () => {
    const d = await detectTarget(fixture("two-compose"), fakeGitRunner);
    expect(d.agentInstructionFile).toBe("CLAUDE.md");
    expect(d.ambiguities).toContain(
      "no agent instruction file found (looked for .claude/CLAUDE.md, CLAUDE.md, AGENTS.md, " +
        ".cursorrules); CLAUDE.md will be created",
    );
  });
});

describe("detectTarget: draft fields", () => {
  test("hooksFile defaults to .claude/settings.local.json with or without .claude/", async () => {
    const withDir = await detectTarget(fixture("claude-dir"), fakeGitRunner);
    expect(withDir.hooksFile).toBe(".claude/settings.local.json");
    const without = await detectTarget(fixture("two-compose"), fakeGitRunner);
    expect(without.hooksFile).toBe(".claude/settings.local.json");
  });

  test("returns the resolved absolute repoPath", async () => {
    const repo = fixture("claude-dir");
    const d = await detectTarget(`${repo}${sep}.${sep}sub${sep}..`, fakeRunner({ repo }));
    expect(d.repoPath).toBe(repo);
  });

  test("fills the remaining draft fields and leaves id and task for the user", async () => {
    const repo = fixture("claude-dir");
    const d = await detectTarget(repo, fakeGitRunner);
    expect(d).toMatchObject({ repoPath: repo, label: "claude-dir", readiness: [] });
    expect(d.commandAllowlist).toEqual([]);
    expect(d.id).toBeUndefined();
    expect(d.task).toBeUndefined();
  });

  test("a nonexistent repoPath throws an error naming the path", async () => {
    const missing = join(tmpdir(), "detect-does-not-exist-7f3a");
    await expect(detectTarget(missing, fakeGitRunner)).rejects.toThrow(missing);
  });

  test("a file as repoPath throws an error naming the path", async () => {
    const file = join(fixture("claude-dir"), "README.md");
    await expect(detectTarget(file, fakeGitRunner)).rejects.toThrow(file);
  });
});

describe("detectTarget: files the studio generated", () => {
  const GENERATED = [
    "#!/usr/bin/env bash",
    generatedMarker("local-validation"),
    "set -euo pipefail",
    "",
  ].join("\n");

  test("a generated dev script is not a run method, so a written repo matches a fresh one", async () => {
    const fresh = await detectTemp(await tempRepo({}));
    const repo = await tempRepo({ "scripts/lab-up.sh": GENERATED });
    const written = await detectTemp(repo, { tracked: ["scripts/lab-up.sh"] });
    expect(written.candidates.map((c) => c.kind)).toEqual(["no-runtime"]);
    expect(written.orchestration).toEqual(fresh.orchestration);
    expect(written.ambiguities).toEqual(fresh.ambiguities);
  });

  test("a hand-written dev script is still a candidate", async () => {
    const repo = await tempRepo({ "scripts/lab-up.sh": "#!/bin/sh\necho start\n" });
    const d = await detectTemp(repo, { tracked: ["scripts/lab-up.sh"] });
    expect(d.candidates.map((c) => c.kind)).toContain("dev-script");
  });
});

describe("detectTarget: detected facts", () => {
  test("a repo with package scripts and a pnpm lock file records them", async () => {
    const scripts = { test: "vitest", build: "tsc" };
    const repo = await tempRepo({
      "package.json": JSON.stringify({ scripts }),
      "pnpm-lock.yaml": "lockfileVersion: 9\n",
      "src/a.ts": "export {};\n",
    });
    const tracked = ["package.json", "pnpm-lock.yaml", "src/a.ts"];
    const now = () => new Date("2026-10-28T00:00:00Z");
    const d = await detectTarget(repo, fakeRunner({ repo, tracked }), now);
    expect(d.detected?.packageScripts).toEqual(scripts);
    expect(d.detected?.packageManager).toBe("pnpm");
    expect(d.detected?.languages).toEqual(["TypeScript"]);
    expect(d.detected?.runMethod).toBe("no-runtime");
    expect(d.detected?.instructionFile).toEqual({ path: "CLAUDE.md", existed: false });
    expect(d.detected?.originRemote).toBeNull();
    expect(d.detected?.detectedAt).toBe("2026-10-28T00:00:00.000Z");
  });

  test("when git cannot list files the manager still comes from the root, languages are empty", async () => {
    const repo = await tempRepo({
      "package.json": JSON.stringify({ scripts: { test: "vitest" } }),
      "pnpm-lock.yaml": "lockfileVersion: 9\n",
      "src/a.ts": "export {};\n",
    });
    const d = await detectTarget(repo, fakeRunner({ repo, gitCode: 128 }));
    expect(d.detected?.packageManager).toBe("pnpm");
    expect(d.detected?.languages).toEqual([]);
    expect(d.detected?.languageDirs).toEqual({});
  });

  test("with two compose files the user must choose and runMethod is the candidate kind", async () => {
    const d = await detectTarget(fixture("two-compose"), fakeGitRunner);
    expect(d.orchestration).toBeUndefined();
    expect(d.detected?.runMethod).toBe("compose");
  });

  test("an existing instruction file is recorded as existing", async () => {
    const repo = await tempRepo({ "AGENTS.md": "rules\n" });
    const d = await detectTemp(repo, { tracked: ["AGENTS.md"] });
    expect(d.detected?.instructionFile).toEqual({ path: "AGENTS.md", existed: true });
  });
});
