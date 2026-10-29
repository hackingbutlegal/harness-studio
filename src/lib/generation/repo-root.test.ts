import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import { repoRootLines, STUDIO_ROOT_LINE } from "@/lib/generation/repo-root";

const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function layout(repoName: string): Promise<{ root: string; repo: string; studio: string }> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "repo-root-")));
  dirs.push(root);
  const repo = join(root, repoName);
  const studio = join(root, `${repoName}_studio`);
  await mkdir(repo);
  await mkdir(join(studio, "scripts"), { recursive: true });
  return { root, repo, studio };
}

describe("repoRootLines", () => {
  test("assigns the quoted path and cds to it", () => {
    expect(repoRootLines("/code/app")).toEqual(["REPO_ROOT='/code/app'", 'cd "$REPO_ROOT"']);
  });

  test("single-quotes a path with a quote, a space and a dollar as data", () => {
    const [assign] = repoRootLines("/it's/my $HOME/app");
    expect(assign).toBe("REPO_ROOT='/it'\\''s/my $HOME/app'");
  });

  test("a script lands in the repo from any caller directory, with the studio root kept", async () => {
    const { repo, studio } = await layout("it's app");
    const script = [
      "#!/usr/bin/env bash",
      "set -euo pipefail",
      STUDIO_ROOT_LINE,
      ...repoRootLines(repo),
      'printf \'%s\\n\' "$PWD" "$STUDIO_ROOT"',
      "",
    ].join("\n");
    await writeFile(join(studio, "scripts", "where.sh"), script);
    const res = spawnSync("bash", [join(studio, "scripts", "where.sh")], {
      cwd: "/",
      encoding: "utf8",
    });
    expect(res.status).toBe(0);
    expect(res.stdout).toBe(`${repo}\n${studio}\n`);
  });

  test("a missing repo fails the script instead of running elsewhere", async () => {
    const { studio } = await layout("gone");
    const script = ["set -euo pipefail", ...repoRootLines("/no/such/repo"), "pwd", ""].join("\n");
    await writeFile(join(studio, "scripts", "lost.sh"), script);
    const res = spawnSync("bash", [join(studio, "scripts", "lost.sh")], { encoding: "utf8" });
    expect(res.status).not.toBe(0);
    expect(res.stdout).toBe("");
  });
});
