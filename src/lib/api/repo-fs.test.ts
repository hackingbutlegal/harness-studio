import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { readRepoFile, removeRepoFile, writeRepoFile } from "@/lib/api/repo-fs";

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
  });

  test("refuses writing through a symlinked directory", async () => {
    await symlink(outside, join(repo, "out"));
    await expect(writeRepoFile(repo, "out/deep/new.txt", "x")).rejects.toThrow("out/deep");
    await expect(readFile(join(outside, "deep/new.txt"), "utf8")).rejects.toThrow();
  });
});

describe("removeRepoFile", () => {
  test("removes a file and is a no-op when it is absent", async () => {
    await writeFile(join(repo, "gone.txt"), "x", "utf8");
    await removeRepoFile(repo, "gone.txt");
    expect(await readRepoFile(repo, "gone.txt")).toBeNull();
    await removeRepoFile(repo, "gone.txt");
  });

  test("refuses a .. escape", async () => {
    await expect(removeRepoFile(repo, "../outside/secret.txt")).rejects.toThrow("../outside");
    expect(await readFile(join(outside, "secret.txt"), "utf8")).toBe("secret");
  });
});
