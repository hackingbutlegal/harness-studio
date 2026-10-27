import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { writeFileAtomic } from "@/lib/fs/atomic";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "atomic-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("writeFileAtomic", () => {
  test("creates missing parents, writes the content and leaves no temp file", async () => {
    const path = join(dir, "a", "b", "f.json");
    await writeFileAtomic(path, "{}\n");
    expect(await readFile(path, "utf8")).toBe("{}\n");
    expect(await readdir(join(dir, "a", "b"))).toEqual(["f.json"]);
  });

  test("replaces an existing file", async () => {
    const path = join(dir, "f.txt");
    await writeFile(path, "old", "utf8");
    await writeFileAtomic(path, "new");
    expect(await readFile(path, "utf8")).toBe("new");
  });

  test("applies the requested mode", async () => {
    const path = join(dir, "run.sh");
    await writeFileAtomic(path, "#!/bin/sh\n", { mode: 0o750 });
    expect((await stat(path)).mode & 0o777).toBe(0o750);
  });

  test("ignores a planted <path>.tmp symlink and leaves its target unchanged", async () => {
    const victim = join(dir, "victim.txt");
    await writeFile(victim, "precious", "utf8");
    const path = join(dir, "f.json");
    await symlink(victim, `${path}.tmp`);
    await writeFileAtomic(path, "data");
    expect(await readFile(victim, "utf8")).toBe("precious");
    expect(await readFile(path, "utf8")).toBe("data");
  });

  test("removes its temp file and rethrows when the rename fails", async () => {
    const path = join(dir, "occupied");
    await mkdir(join(path, "child"), { recursive: true });
    await expect(writeFileAtomic(path, "x")).rejects.toThrow();
    expect((await readdir(dir)).toSorted()).toEqual(["occupied"]);
  });
});
