import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  ensureRepoDir,
  readRepoFile,
  removeRepoFile,
  workRelPath,
  writeRepoFile,
} from "@/lib/api/repo-fs";

let root: string;
let repo: string;
let outside: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "repo-fs-"));
  repo = join(root, "repo");
  outside = join(root, "outside");
  await mkdir(repo);
  await mkdir(outside);
  await writeFile(join(outside, "secret.txt"), "secret", "utf8");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("readRepoFile", () => {
  test("returns content for a file inside the repo and null when absent", async () => {
    await writeFile(join(repo, "a.md"), "hello", "utf8");
    expect(await readRepoFile(repo, "a.md")).toBe("hello");
    expect(await readRepoFile(repo, "missing.md")).toBeNull();
  });

  test("refuses a .. escape and names the path", async () => {
    await expect(readRepoFile(repo, "../outside/secret.txt")).rejects.toThrow(
      "../outside/secret.txt",
    );
  });

  test("refuses an absolute path", async () => {
    const abs = join(outside, "secret.txt");
    await expect(readRepoFile(repo, abs)).rejects.toThrow(abs);
  });

  test("refuses a symlink that resolves outside the repo", async () => {
    await symlink(join(outside, "secret.txt"), join(repo, "link.txt"));
    await expect(readRepoFile(repo, "link.txt")).rejects.toThrow("link.txt");
  });

  test("allows a file name that merely starts with two dots", async () => {
    await writeFile(join(repo, "..notes"), "ok", "utf8");
    expect(await readRepoFile(repo, "..notes")).toBe("ok");
  });
});

describe("writeRepoFile", () => {
  test("creates parent directories and writes the content", async () => {
    await writeRepoFile(repo, ".work/nested/x.json", "{}");
    expect(await readFile(join(repo, ".work/nested/x.json"), "utf8")).toBe("{}");
  });

  test("refuses a .. escape and writes nothing outside", async () => {
    await expect(writeRepoFile(repo, "../outside/new.txt", "x")).rejects.toThrow(
      "../outside/new.txt",
    );
    await expect(readFile(join(outside, "new.txt"), "utf8")).rejects.toThrow();
  });

  test("refuses an absolute path", async () => {
    const abs = join(outside, "new.txt");
    await expect(writeRepoFile(repo, abs, "x")).rejects.toThrow(abs);
  });

  test("refuses writing through a symlinked file", async () => {
    await symlink(join(outside, "secret.txt"), join(repo, "link.txt"));
    await expect(writeRepoFile(repo, "link.txt", "pwned")).rejects.toThrow("link.txt");
    expect(await readFile(join(outside, "secret.txt"), "utf8")).toBe("secret");
    expect(await readdir(outside)).toEqual(["secret.txt"]);
  });

  test("refuses writing through a symlinked directory", async () => {
    await symlink(outside, join(repo, "out"));
    await expect(writeRepoFile(repo, "out/deep/new.txt", "x")).rejects.toThrow("out/deep");
    expect(await readdir(outside)).toEqual(["secret.txt"]);
  });
});

describe("writeRepoFile modes", () => {
  test("keeps an existing file's mode", async () => {
    const path = join(repo, "run.sh");
    await writeFile(path, "old", "utf8");
    await chmod(path, 0o755);
    await writeRepoFile(repo, "run.sh", "new");
    expect((await stat(path)).mode & 0o777).toBe(0o755);
    expect(await readFile(path, "utf8")).toBe("new");
  });
});

describe("removeRepoFile", () => {
  test("removes a regular file and ignores a missing one", async () => {
    await writeFile(join(repo, "AGENTS.md"), "x", "utf8");
    await removeRepoFile(repo, "AGENTS.md");
    await expect(stat(join(repo, "AGENTS.md"))).rejects.toThrow();
    await removeRepoFile(repo, "AGENTS.md");
  });

  test("refuses a symlink and leaves its target in place", async () => {
    await symlink(join(outside, "secret.txt"), join(repo, "AGENTS.md"));
    await expect(removeRepoFile(repo, "AGENTS.md")).rejects.toThrow("AGENTS.md");
    expect(await readFile(join(outside, "secret.txt"), "utf8")).toBe("secret");
    expect((await stat(join(repo, "AGENTS.md"))).isFile()).toBe(true);
  });

  test("refuses a directory, a .. escape and an absolute path", async () => {
    await mkdir(join(repo, "dir"));
    await expect(removeRepoFile(repo, "dir")).rejects.toThrow("not a regular file");
    await expect(removeRepoFile(repo, "../outside/secret.txt")).rejects.toThrow("escapes");
    await expect(removeRepoFile(repo, join(outside, "secret.txt"))).rejects.toThrow("absolute");
    expect(await readFile(join(outside, "secret.txt"), "utf8")).toBe("secret");
  });
});

describe("ensureRepoDir", () => {
  test("creates nested directories and returns the absolute path", async () => {
    const dir = await ensureRepoDir(repo, ".work/results");
    expect(dir.endsWith(join(".work", "results"))).toBe(true);
    expect((await stat(dir)).isDirectory()).toBe(true);
  });

  test("refuses a symlinked leaf and creates nothing outside", async () => {
    await mkdir(join(repo, ".work"));
    await symlink(outside, join(repo, ".work", "results"));
    await expect(ensureRepoDir(repo, ".work/results")).rejects.toThrow(".work/results");
    expect(await readdir(outside)).toEqual(["secret.txt"]);
  });

  test("refuses a symlinked parent before creating anything under it", async () => {
    await symlink(outside, join(repo, ".work"));
    await expect(ensureRepoDir(repo, ".work/jobs")).rejects.toThrow(".work is a symlink");
    expect(await readdir(outside)).toEqual(["secret.txt"]);
  });

  test("refuses a file in the way", async () => {
    await writeFile(join(repo, ".work"), "x", "utf8");
    await expect(ensureRepoDir(repo, ".work/jobs")).rejects.toThrow("not a directory");
  });

  test("refuses a .. escape", async () => {
    await expect(ensureRepoDir(repo, "../outside/x")).rejects.toThrow("../outside/x");
  });
});

describe("workRelPath", () => {
  test("prefixes a nested path with .work/ and normalizes it", () => {
    expect(workRelPath("context/./errors.raw.txt")).toBe(".work/context/errors.raw.txt");
    expect(workRelPath("a/b/../c.md")).toBe(".work/a/c.md");
  });

  test.each(["", ".", "/etc/passwd", "..", "../scripts/x.sh", "a/../../x", "..\\x"])(
    "refuses %j",
    (rel) => {
      expect(() => workRelPath(rel)).toThrow(/Refusing \.work path/);
    },
  );
});
