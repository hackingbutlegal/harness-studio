import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import { BadRequestError } from "@/lib/api/errors";
import type { ContextFilter } from "@/lib/components/context-management/config";
import {
  filterFiles,
  filterScript,
  instructionBody,
} from "@/lib/components/context-management/generate";

const GREP: ContextFilter = {
  name: "errors",
  question: "Which errors did the api log?",
  command: "printf 'boot ok\\nERROR db timeout\\nrequest ok\\n'",
  filter: { kind: "grep", pattern: "ERROR|FATAL" },
  predicate: { kind: "contains", text: "ERROR db timeout" },
};

const JQ: ContextFilter = {
  name: "ports",
  question: "Which ports are published?",
  command: `printf '[{"Name":"api","Port":8080},{"Name":"db","Port":5432}]'`,
  filter: { kind: "jq", expr: "[.[].Port]" },
  predicate: { kind: "jq", test: "index(8080) != null" },
};

const JQ_INSTALLED = spawnSync("jq", ["--version"]).status === 0;

const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

/** Writes a filter's generated files into a fresh repo and runs its script with bash. */
async function runScript(filter: ContextFilter) {
  const repo = await mkdtemp(join(tmpdir(), "context-filter-"));
  dirs.push(repo);
  await mkdir(join(repo, "filters"));
  await mkdir(join(repo, "scripts"));
  for (const file of filterFiles(filter)) {
    await writeFile(join(repo, file.path), file.content, "utf8");
  }
  const res = spawnSync("bash", [join(repo, "scripts", `filter-${filter.name}.sh`)], {
    cwd: tmpdir(),
    encoding: "utf8",
  });
  return { status: res.status, stdout: res.stdout, stderr: res.stderr };
}

describe("filterScript", () => {
  test("a grep script runs the shell-quoted argv into grep -E -f", () => {
    const script = filterScript({ ...GREP, command: "docker compose logs --no-color api" });
    expect(script.startsWith("#!/usr/bin/env bash\nset -euo pipefail\n")).toBe(true);
    expect(script).toContain(`cd "$(dirname "$0")/.."`);
    expect(script).toContain(
      "'docker' 'compose' 'logs' '--no-color' 'api' | " +
        `{ grep -E -f 'filters/errors.grep' || [ "$?" -eq 1 ]; }`,
    );
    expect(script).not.toContain("bash -c");
  });

  test("the script turns core.fsmonitor off for the command and the filter", async () => {
    const res = await runScript({
      ...GREP,
      command: "env",
      filter: { kind: "grep", pattern: "^GIT_CONFIG_(COUNT|KEY_0|VALUE_0)=" },
    });
    expect(res.status).toBe(0);
    expect(res.stdout.trim().split("\n").toSorted()).toEqual([
      "GIT_CONFIG_COUNT=1",
      "GIT_CONFIG_KEY_0=core.fsmonitor",
      "GIT_CONFIG_VALUE_0=false",
    ]);
  });

  test("a jq script pipes into jq -c -f with the filter file", () => {
    const script = filterScript({ ...JQ, command: "docker compose ps --format json" });
    expect(script).toContain(
      "'docker' 'compose' 'ps' '--format' 'json' | jq -c -f 'filters/ports.jq'",
    );
  });

  test("a command with shell syntax stays data: quotes, semicolons and $VAR", () => {
    const script = filterScript({ ...GREP, command: `echo "it's; $HOME" && touch /x` });
    expect(script).toContain("'echo' 'it'\\''s; $HOME' '&&' 'touch' '/x' |");
  });

  test("an untokenizable command is a BadRequestError naming the filter", () => {
    expect(() => filterScript({ ...GREP, command: "printf 'oops" })).toThrow(BadRequestError);
    expect(() => filterScript({ ...GREP, command: "printf 'oops" })).toThrow(/"errors"/);
  });

  test("the grep script prints only the matching lines", async () => {
    const res = await runScript(GREP);
    expect(res.status).toBe(0);
    expect(res.stdout).toBe("ERROR db timeout\n");
  });

  test("the grep script exits 0 with no output when no line matched", async () => {
    const res = await runScript({ ...GREP, filter: { kind: "grep", pattern: "PANIC" } });
    expect(res.status).toBe(0);
    expect(res.stdout).toBe("");
  });

  test("the script exits non-zero when the noisy command fails", async () => {
    const res = await runScript({ ...GREP, command: "ls /no-such-dir-for-context-check" });
    expect(res.status).not.toBe(0);
  });

  test("the grep script exits non-zero when grep itself errors", async () => {
    const res = await runScript({ ...GREP, filter: { kind: "grep", pattern: "(" } });
    expect(res.status).not.toBe(0);
  });

  test.skipIf(!JQ_INSTALLED)("the jq script prints the program's compact JSON", async () => {
    const res = await runScript(JQ);
    expect(res.status).toBe(0);
    expect(res.stdout).toBe("[8080,5432]\n");
  });
});

describe("filterFiles", () => {
  test("writes the pattern or program as the file, plus the script", () => {
    expect(filterFiles(GREP)).toEqual([
      { path: "filters/errors.grep", content: "ERROR|FATAL\n" },
      { path: "scripts/filter-errors.sh", content: filterScript(GREP) },
    ]);
    expect(filterFiles(JQ)[0]).toEqual({ path: "filters/ports.jq", content: "[.[].Port]\n" });
  });
});

describe("instructionBody", () => {
  test("tells the agent, per question, which script to run and what defines the answer", () => {
    const body = instructionBody({ filters: [GREP, JQ] });
    expect(body).toContain("## Context management");
    expect(body).toContain("### errors");
    expect(body).toContain("- question: Which errors did the api log?");
    expect(body).toContain("- run `bash scripts/filter-errors.sh` instead of `printf");
    expect(body).toContain(
      "- keeps: the lines matching the extended regex `ERROR|FATAL` (`filters/errors.grep`)",
    );
    expect(body).toContain("- contains the answer when: the output contains `ERROR db timeout`");
    expect(body).toContain("### ports");
    expect(body).toContain("emits, as compact JSON: `[.[].Port]`");
    expect(body).toContain("`jq -e` with the test `index(8080) != null` succeeds");
    expect(body).toContain("stderr is not filtered");
    expect(body).toContain("### What the check proves");
    expect(body).toContain("not for every later");
  });

  test("puts multi-line values on one line", () => {
    const body = instructionBody({ filters: [{ ...GREP, question: "Which\nerrors?" }] });
    expect(body).toContain("- question: Which errors?");
  });

  test("refuses a value containing a harness-studio marker", () => {
    const filter = { ...GREP, question: "<!-- /harness-studio:context-management -->" };
    expect(() => instructionBody({ filters: [filter] })).toThrow(BadRequestError);
  });
});
