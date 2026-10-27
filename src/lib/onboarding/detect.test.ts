import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, test } from "vitest";

import type { RunResult, Runner } from "@/lib/evidence/git";
import { detectTarget } from "@/lib/onboarding/detect";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "__fixtures__");

function fixture(name: string): string {
  return join(FIXTURES, name);
}

const TRACKED_FIXTURE_FILES = ["docker-compose.yml", "README.md", ".claude/CLAUDE.md"];

interface FakeOptions {
  tracked?: string[];
  gitCode?: number;
  docker?: number;
  podman?: number;
}

function fakeRunner(options: FakeOptions = {}): Runner {
  const { tracked = TRACKED_FIXTURE_FILES, gitCode = 0, docker = 0, podman = 1 } = options;
  return async (cmd, args): Promise<RunResult> => {
    if (cmd === "git" && args.includes("ls-files")) {
      const stdout = gitCode === 0 ? tracked.map((path) => `${path}\0`).join("") : "";
      const stderr = gitCode === 0 ? "" : "fatal: not a git repository";
      return { code: gitCode, stdout, stderr };
    }
    if (cmd === "docker") {
      return { code: docker, stdout: "Docker version 28.0.0", stderr: "" };
    }
    if (cmd === "podman") {
      return { code: podman, stdout: "podman version 5.0.0", stderr: "" };
    }
    return { code: 127, stdout: "", stderr: `unexpected command ${cmd}` };
  };
}

const fakeGitRunner = fakeRunner();

async function tempRepo(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "detect-"));
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, content);
  }
  return root;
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
    expect(line).toContain("dev/bwdata/docker/docker-compose.yml");
  });

  test("an untracked compose candidate is flagged tracked:false", async () => {
    const d = await detectTarget(fixture("two-compose"), fakeGitRunner);
    const bwdata = d.candidates.find((c) => c.path.includes("bwdata"));
    expect(bwdata?.tracked).toBe(false);
    expect(bwdata?.note).toContain("untracked");
    expect(d.candidates.find((c) => c.path === "docker-compose.yml")?.tracked).toBe(true);
  });

  test("a single compose file becomes the compose orchestration", async () => {
    const repo = await tempRepo({ "deploy/compose.yaml": "# only stack\n" });
    const d = await detectTarget(repo, fakeRunner({ tracked: ["deploy/compose.yaml"] }));
    expect(d.orchestration?.adapter).toBe("compose");
    expect(d.orchestration?.handle).toEqual({
      file: "deploy/compose.yaml",
      project: repo.split("/").at(-1),
    });
    expect(d.ambiguities.some((a) => a.includes("compose"))).toBe(false);
  });

  test("an empty repo yields the no-runtime candidate and adapter", async () => {
    const repo = await tempRepo({});
    const d = await detectTarget(repo, fakeGitRunner);
    expect(d.candidates).toHaveLength(1);
    expect(d.candidates[0]).toMatchObject({ kind: "no-runtime", path: "", tracked: false });
    expect(d.orchestration).toEqual({ adapter: "no-runtime", handle: {} });
  });

  test("a lone non-compose run candidate is named but not picked", async () => {
    const repo = await tempRepo({ Dockerfile: "# image\nFROM scratch\n" });
    const d = await detectTarget(repo, fakeRunner({ tracked: ["Dockerfile"] }));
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
    const d = await detectTarget(repo, fakeGitRunner);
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
    const d = await detectTarget(repo, fakeGitRunner);
    const tasks = d.candidates.filter((c) => c.kind === "package-task").map((c) => c.note);
    expect(tasks).toHaveLength(2);
    expect(tasks.some((n) => n.includes("dev") && n.includes("next dev"))).toBe(true);
    const make = d.candidates.filter((c) => c.kind === "makefile-task");
    expect(make.map((c) => c.note.includes("up"))).toEqual([true]);
  });

  test("skips .git, node_modules and .work", async () => {
    const repo = await tempRepo({
      ".git/compose.yml": "# x\n",
      "node_modules/pkg/compose.yml": "# x\n",
      ".work/compose.yml": "# x\n",
    });
    const d = await detectTarget(repo, fakeGitRunner);
    expect(d.candidates.map((c) => c.kind)).toEqual(["no-runtime"]);
  });

  test("finds compose files at depth 4 but not depth 5", async () => {
    const repo = await tempRepo({
      "a/b/c/d/compose.yml": "# depth 4\n",
      "a/b/c/d/e/compose.yml": "# depth 5\n",
    });
    const d = await detectTarget(repo, fakeGitRunner);
    expect(d.candidates.map((c) => c.path)).toEqual(["a/b/c/d/compose.yml"]);
  });
});

describe("detectTarget: git and engine", () => {
  test("a non-git directory marks every candidate untracked and says so", async () => {
    const d = await detectTarget(fixture("two-compose"), fakeRunner({ gitCode: 128 }));
    expect(d.candidates.every((c) => !c.tracked)).toBe(true);
    expect(d.ambiguities).toContain("not a git repository: tracked status unknown");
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

describe("detectTarget: instruction file and draft fields", () => {
  test("detects .claude/CLAUDE.md as the instruction file", async () => {
    const d = await detectTarget(fixture("claude-dir"), fakeGitRunner);
    expect(d.agentInstructionFile).toBe(".claude/CLAUDE.md");
  });

  test("resolves @imports and reports unresolved ones", async () => {
    const d = await detectTarget(fixture("claude-dir"), fakeGitRunner);
    expect(d.instructionImports).toEqual(["README.md"]);
    expect(d.ambiguities).toContain("unresolved @import: @missing/file.md");
  });

  test("an @import that escapes the repo is unresolved", async () => {
    const repo = await tempRepo({ "AGENTS.md": "# agents\n@../outside.md\n" });
    const d = await detectTarget(repo, fakeGitRunner);
    expect(d.agentInstructionFile).toBe("AGENTS.md");
    expect(d.instructionImports).toEqual([]);
    expect(d.ambiguities).toContain("unresolved @import: @../outside.md");
  });

  test("hooksFile defaults under .claude/ only when it exists", async () => {
    const withDir = await detectTarget(fixture("claude-dir"), fakeGitRunner);
    expect(withDir.hooksFile).toBe(".claude/settings.local.json");
    const without = await detectTarget(fixture("two-compose"), fakeGitRunner);
    expect(without.hooksFile).toBeUndefined();
  });

  test("a repo without an instruction file says so", async () => {
    const d = await detectTarget(fixture("two-compose"), fakeGitRunner);
    expect(d.agentInstructionFile).toBeUndefined();
    expect(d.ambiguities.some((a) => a.startsWith("no agent instruction file"))).toBe(true);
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
