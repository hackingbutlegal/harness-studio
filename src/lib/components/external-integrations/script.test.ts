import { spawnSync } from "node:child_process";
import { link, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { assessResponse, fetchArgs } from "@/lib/components/external-integrations/github";
import { factMarkdown } from "@/lib/components/external-integrations/record";
import {
  ghFactScript,
  SCRIPT_RECORD,
  SCRIPT_RESPONSE,
} from "@/lib/components/external-integrations/script";
import type { Settings } from "@/lib/components/external-integrations/settings";

const QUESTION = "Which branch does GitHub treat as default?";
const REPO = { full_name: "Octo/Hello", default_branch: "main", pushed_at: "2026-10-26T10:00:00Z" };
const PINNED: Settings = {
  question: QUESTION,
  slug: "octo/hello",
  requiredFields: ["default_branch", "pushed_at"],
  staleAfterHours: 24,
};

type Run = { status: number | null; stdout: string; stderr: string };

let dir = "";

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "gh-fact-sh-"));
  await mkdir(join(dir, "scripts"));
  await mkdir(join(dir, "bin"));
  const curl = [
    "#!/bin/sh",
    `printf '%s\\n' "$@" > "${dir}/curl-args"`,
    `cat "${dir}/response"`,
    `exit "$(cat "${dir}/curl-code")"`,
  ].join("\n");
  const git = [
    "#!/bin/sh",
    `printf '%s\\n' "$@" > "${dir}/git-args"`,
    `if [ -f "${dir}/remote" ]; then cat "${dir}/remote"; exit 0; fi`,
    "echo \"error: No such remote 'origin'\" >&2",
    "exit 2",
  ].join("\n");
  await writeFile(join(dir, "bin", "curl"), `${curl}\n`, { mode: 0o755 });
  await writeFile(join(dir, "bin", "git"), `${git}\n`, { mode: 0o755 });
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function respond(body: string, status: number, code = 0): Promise<void> {
  await writeFile(join(dir, "response"), `${body}\n${status}`, "utf8");
  await writeFile(join(dir, "curl-code"), String(code), "utf8");
}

async function runScript(settings: Settings): Promise<Run> {
  await writeFile(join(dir, "scripts", "gh-fact.sh"), ghFactScript(settings), "utf8");
  const path = [join(dir, "bin"), dirname(process.execPath), "/usr/bin", "/bin"].join(":");
  const res = spawnSync("bash", [join(dir, "scripts", "gh-fact.sh")], {
    cwd: tmpdir(),
    env: { ...process.env, PATH: path, HOME: dir },
    encoding: "utf8",
  });
  return { status: res.status, stdout: res.stdout, stderr: res.stderr };
}

async function readOrNull(rel: string): Promise<string | null> {
  try {
    return await readFile(join(dir, rel), "utf8");
  } catch {
    return null;
  }
}

async function curlArgs(): Promise<string[] | null> {
  const text = await readOrNull("curl-args");
  return text === null ? null : text.replace(/\n$/, "").split("\n");
}

describe("gh-fact.sh with a configured slug", () => {
  test("prints and saves a record that starts with the question; exits 0", async () => {
    await respond(JSON.stringify(REPO), 200);
    const run = await runScript(PINNED);
    expect(run.status).toBe(0);
    const lines = run.stdout.split("\n");
    expect(lines[0]).toBe(`Question: ${QUESTION}`);
    expect(lines).toContain("- source_url: https://api.github.com/repos/octo/hello");
    expect(lines).toContain("- http_status: 200");
    expect(run.stdout).toMatch(/^- retrieved_at: \d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/m);
    expect(lines).toContain('- full_name: "Octo/Hello"');
    expect(lines).toContain('- default_branch: "main"');
    expect(lines).toContain("- blocker: (none)");
    expect(await readOrNull(SCRIPT_RECORD)).toBe(run.stdout);
    expect(await readOrNull(SCRIPT_RESPONSE)).toBe(`${JSON.stringify(REPO)}\n`);
  });

  test("sends exactly the fixed bounded curl argv, and never touches git", async () => {
    await respond(JSON.stringify(REPO), 200);
    await runScript(PINNED);
    expect(await curlArgs()).toEqual(fetchArgs("octo/hello"));
    expect(await readOrNull("git-args")).toBeNull();
  });

  test("a wrong identity exits 1 and records the blocker", async () => {
    await respond(JSON.stringify({ ...REPO, full_name: "other/repo" }), 200);
    const run = await runScript(PINNED);
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('- blocker: wrong identity: full_name is "other/repo"');
  });

  test("a missing required field exits 1 and is named", async () => {
    await respond(JSON.stringify({ full_name: "octo/hello" }), 200);
    const run = await runScript(PINNED);
    expect(run.status).toBe(1);
    expect(run.stdout).toContain("- pushed_at: (missing)");
    expect(run.stdout).toContain(
      "- blocker: the response lacks required field(s): default_branch, pushed_at",
    );
  });

  test("a null required field counts as missing and exits 1", async () => {
    await respond(JSON.stringify({ ...REPO, pushed_at: null }), 200);
    const run = await runScript(PINNED);
    expect(run.status).toBe(1);
    expect(run.stdout).toContain("- pushed_at: (missing)");
    expect(run.stdout).toContain("- blocker: the response lacks required field(s): pushed_at");
  });

  test("a null full_name is a missing identity and exits 1", async () => {
    await respond(JSON.stringify({ ...REPO, full_name: null }), 200);
    const run = await runScript(PINNED);
    expect(run.status).toBe(1);
    expect(run.stdout).toContain("- full_name: (missing)");
    expect(run.stdout).toContain("- blocker: wrong identity: full_name is missing, not octo/hello");
  });

  test("a 2xx body that is not JSON exits 1", async () => {
    await respond("<html>", 200);
    const run = await runScript(PINNED);
    expect(run.status).toBe(1);
    expect(run.stdout).toContain("- blocker: the response is not JSON");
  });

  test("a non-2xx status exits 1 without reading fields", async () => {
    await respond(JSON.stringify({ message: "Not Found" }), 404);
    const run = await runScript(PINNED);
    expect(run.status).toBe(1);
    expect(run.stdout).toContain("- http_status: 404");
    expect(run.stdout).toContain("- blocker: GitHub answered HTTP 404, not a success status");
    expect(run.stdout).not.toContain("full_name");
  });

  test("a transport failure exits 1 and writes no record", async () => {
    await respond("", 0, 6);
    const run = await runScript(PINNED);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("transport failure: curl exited 6");
    expect(await readOrNull(SCRIPT_RECORD)).toBeNull();
  });

  test("a question with quotes and line breaks stays one quoted line", async () => {
    await respond(JSON.stringify(REPO), 200);
    const run = await runScript({ ...PINNED, question: "it's $(touch x)\n`y`" });
    expect(run.stdout.split("\n")[0]).toBe("Question: it's $(touch x) `y`");
    expect(await readOrNull("x")).toBeNull();
  });
});

describe("gh-fact.sh deriving the slug from origin", () => {
  const DERIVED: Settings = { ...PINNED, slug: undefined };

  test.each([
    ["https://github.com/Octo/Hello.git\n", "Octo/Hello"],
    ["git@github.com:octo/hello\n", "octo/hello"],
  ])("derives the slug from %j", async (remote, slug) => {
    await writeFile(join(dir, "remote"), remote, "utf8");
    await respond(JSON.stringify(REPO), 200);
    const run = await runScript(DERIVED);
    expect(run.status).toBe(0);
    expect(await curlArgs()).toEqual(fetchArgs(slug));
    expect(await readOrNull("git-args")).toBe(
      "-c\ncore.fsmonitor=false\nremote\nget-url\norigin\n",
    );
  });

  test("refuses a remote that is not github.com, without printing it", async () => {
    await writeFile(join(dir, "remote"), "https://user:s3cret@gitlab.com/o/r.git\n", "utf8");
    const run = await runScript(DERIVED);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain("gh-fact: origin is not git@github.com:<owner>/<repo>");
    expect(`${run.stdout}${run.stderr}`).not.toContain("s3cret");
    expect(await curlArgs()).toBeNull();
  });

  test("refuses a missing origin remote", async () => {
    const run = await runScript(DERIVED);
    expect(run.status).toBe(2);
    expect(await curlArgs()).toBeNull();
  });

  test.each(["git@github.com:octo/..", "https://github.com/octo/a b"])(
    "refuses the derived slug from %j",
    async (remote) => {
      await writeFile(join(dir, "remote"), `${remote}\n`, "utf8");
      const run = await runScript(DERIVED);
      expect(run.status).toBe(2);
      expect(run.stderr).toContain("gh-fact: refusing the slug");
      expect(await curlArgs()).toBeNull();
    },
  );
});

describe("gh-fact.sh output paths", () => {
  let outside = "";

  beforeEach(async () => {
    outside = await mkdtemp(join(tmpdir(), "gh-fact-outside-"));
    await writeFile(join(outside, "victim.txt"), "keep\n", "utf8");
  });

  afterEach(async () => {
    await rm(outside, { recursive: true, force: true });
  });

  async function outsideUntouched(): Promise<void> {
    expect(await readdir(outside)).toEqual(["victim.txt"]);
    expect(await readFile(join(outside, "victim.txt"), "utf8")).toBe("keep\n");
  }

  test.each([".work", ".work/integrations"])(
    "refuses a symlinked %s before fetching and writes nothing outside the repo",
    async (linked) => {
      await mkdir(join(dir, dirname(linked)), { recursive: true });
      await symlink(outside, join(dir, linked));
      await respond(JSON.stringify(REPO), 200);
      const run = await runScript(PINNED);
      expect(run.status).toBe(2);
      expect(run.stderr).toContain(`gh-fact: refusing to write through the symlink ${linked}`);
      expect(await curlArgs()).toBeNull();
      await outsideUntouched();
    },
  );

  test.each([SCRIPT_RESPONSE, SCRIPT_RECORD])(
    "refuses a symlink at %s before fetching and leaves its target alone",
    async (linked) => {
      await mkdir(join(dir, ".work", "integrations"), { recursive: true });
      await symlink(join(outside, "victim.txt"), join(dir, linked));
      await respond(JSON.stringify(REPO), 200);
      const run = await runScript(PINNED);
      expect(run.status).toBe(2);
      expect(run.stderr).toContain(`gh-fact: refusing to write through the symlink ${linked}`);
      expect(await curlArgs()).toBeNull();
      await outsideUntouched();
    },
  );

  test("replaces each output through a temp file, so a hard link is not written through", async () => {
    await mkdir(join(dir, ".work", "integrations"), { recursive: true });
    for (const output of [SCRIPT_RESPONSE, SCRIPT_RECORD]) {
      await link(join(outside, "victim.txt"), join(dir, output));
    }
    await respond(JSON.stringify(REPO), 200);
    const run = await runScript(PINNED);
    expect(run.status).toBe(0);
    await outsideUntouched();
    expect(await readOrNull(SCRIPT_RECORD)).toBe(run.stdout);
    expect((await readdir(join(dir, ".work", "integrations"))).sort()).toEqual([
      "gh-fact.md",
      "gh-fact.response.txt",
    ]);
  });

  test("a write that fails leaves no temp file behind", async () => {
    await mkdir(join(dir, ".work", "integrations"), { recursive: true });
    await mkdir(join(dir, SCRIPT_RESPONSE), { mode: 0o500 });
    await respond(JSON.stringify(REPO), 200);
    const run = await runScript(PINNED);
    expect(run.status).not.toBe(0);
    expect(await readdir(join(dir, ".work", "integrations"))).toEqual(["gh-fact.response.txt"]);
  });
});

describe("gh-fact.sh and the studio's check agree", () => {
  function afterRetrievedAt(record: string): string[] {
    const lines = record.split("\n");
    return lines.slice(lines.findIndex((line) => line.startsWith("- retrieved_at: ")) + 1);
  }

  test.each([
    ["the right identity and fields", REPO],
    ["a null required field", { ...REPO, default_branch: null }],
    ["a null full_name", { ...REPO, full_name: null }],
    ["a numeric full_name", { ...REPO, full_name: 7 }],
    ["another repo", { ...REPO, full_name: "other/repo" }],
    ["absent fields", { full_name: "octo/hello" }],
  ])("on %s: the same field lines, blocker and verdict", async (_, repo) => {
    const body = JSON.stringify(repo);
    await respond(body, 200);
    const run = await runScript(PINNED);
    const assessment = assessResponse({ status: 200, body }, "octo/hello", PINNED.requiredFields);
    const studio = factMarkdown({
      question: QUESTION,
      url: "https://api.github.com/repos/octo/hello",
      status: 200,
      retrievedAt: "2026-10-27T12:00:00.000Z",
      fieldNames: ["full_name", ...PINNED.requiredFields],
      assessment,
    });
    expect(afterRetrievedAt(run.stdout)).toEqual(afterRetrievedAt(studio));
    expect(run.status).toBe(assessment.blocker === undefined ? 0 : 1);
  });
});

describe("ghFactScript text", () => {
  test("is strict bash, cds to the repo and carries no credential flags", () => {
    const script = ghFactScript(PINNED);
    expect(script.startsWith("#!/usr/bin/env bash\nset -euo pipefail\n")).toBe(true);
    expect(script).toContain(`cd "$(dirname "$0")/.."`);
    const curlLines = script
      .split("\n")
      .filter((line) => /\bcurl\b/.test(line) && !line.trimStart().startsWith("#"));
    expect(curlLines.filter((line) => line.includes("$(curl"))).toEqual([
      "response=$(curl -q --proto =https --max-time 15 --max-filesize 262144 --retry 0 -sS " +
        "-o - -w '\\n%{http_code}' -- \"$url\") || code=$?",
    ]);
    for (const word of ["--netrc", "Authorization", "--location", "--user", "--header"]) {
      expect(script).not.toContain(word);
    }
  });

  test("is deterministic and quotes every config value", () => {
    const settings: Settings = { ...PINNED, slug: "o/r", requiredFields: ["owner.login"] };
    expect(ghFactScript(settings)).toBe(ghFactScript(settings));
    expect(ghFactScript(settings)).toContain("slug='o/r'");
    expect(ghFactScript(settings)).toContain(`-- "$slug" 'owner.login' >>`);
    expect(ghFactScript({ ...settings, requiredFields: [] })).toContain(`-- "$slug" >>`);
  });
});
