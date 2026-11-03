import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { freeStudioPath, studioDirProblem } from "@/lib/api/studio-dir";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "studio-dir-"));
  await mkdir(join(root, "repo"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

type Setup = (studio: string) => Promise<void>;

const noop: Setup = async () => {};

const cases: { name: string; setup: Setup; problem: RegExp | undefined }[] = [
  { name: "missing", setup: noop, problem: undefined },
  { name: "a real directory", setup: (p) => mkdir(p), problem: undefined },
  {
    name: "a regular file",
    setup: (p) => writeFile(p, "x"),
    problem: /not a directory.*move it aside/,
  },
  {
    name: "a symlink to a directory",
    setup: async (p) => {
      await mkdir(join(root, "elsewhere"));
      await symlink(join(root, "elsewhere"), p);
    },
    problem: /is a symlink/,
  },
  {
    name: "a dangling symlink",
    setup: (p) => symlink(join(root, "nowhere"), p),
    problem: /is a symlink/,
  },
];

describe("studioDirProblem on the studio path", () => {
  test.each(cases)("$name", async ({ setup, problem }) => {
    const studio = join(root, "repo_studio");
    await setup(studio);
    const result = await studioDirProblem(join(root, "repo"), studio);
    if (problem === undefined) {
      expect(result).toBeUndefined();
    } else {
      expect(result).toMatch(problem);
      expect(result).toContain(studio);
    }
  });
});

describe("freeStudioPath", () => {
  test("is the plain sibling when nothing is there", async () => {
    expect(await freeStudioPath(join(root, "repo"))).toBe(join(root, "repo_studio"));
  });

  test("skips an existing directory, then the numbered ones in order", async () => {
    await mkdir(join(root, "repo_studio"));
    expect(await freeStudioPath(join(root, "repo"))).toBe(join(root, "repo_studio_2"));
    await mkdir(join(root, "repo_studio_2"));
    await mkdir(join(root, "repo_studio_3"));
    expect(await freeStudioPath(join(root, "repo"))).toBe(join(root, "repo_studio_4"));
  });

  test("treats a file or a symlink at a sibling as taken", async () => {
    await writeFile(join(root, "repo_studio"), "x");
    await symlink(join(root, "nowhere"), join(root, "repo_studio_2"));
    expect(await freeStudioPath(join(root, "repo"))).toBe(join(root, "repo_studio_3"));
  });
});

describe("studioDirProblem on the repo path", () => {
  test("a missing repo is named", async () => {
    const repo = join(root, "missing");
    expect(await studioDirProblem(repo, join(root, "missing_studio"))).toMatch(
      new RegExp(`${repo}.*not a directory`),
    );
  });

  test("a file as repo is named", async () => {
    const repo = join(root, "a-file");
    await writeFile(repo, "x");
    expect(await studioDirProblem(repo, join(root, "a-file_studio"))).toContain(repo);
  });

  test("a repo reached through a symlink is still a directory", async () => {
    const link = join(root, "link");
    await symlink(join(root, "repo"), link);
    expect(await studioDirProblem(link, join(root, "link_studio"))).toBeUndefined();
  });
});
