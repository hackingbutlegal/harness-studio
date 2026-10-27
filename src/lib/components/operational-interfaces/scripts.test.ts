import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { tokenizeCommand } from "@/lib/adapters/probes";
import type { OperationalCommand } from "@/lib/components/operational-interfaces/config";
import {
  commandScript,
  justfile,
  JUSTFILE_HEADER,
  statusScript,
} from "@/lib/components/operational-interfaces/scripts";
import {
  expectedViewLine,
  NO_RESULTS_LINE,
  STATUS_VIEW_SNIPPET,
} from "@/lib/components/operational-interfaces/view";

let repo: string;

beforeEach(async () => {
  repo = await realpath(await mkdtemp(join(tmpdir(), "oi-scripts-")));
  await mkdir(join(repo, "scripts"));
  await mkdir(join(repo, "bin"));
});

afterEach(async () => {
  await rm(repo, { recursive: true, force: true });
});

const PATH = () => [join(repo, "bin"), dirname(process.execPath), "/usr/bin", "/bin"].join(":");

/** Writes `content` to `scripts/<name>.sh` and runs it with bash from `/`, outside the repo. */
async function runScript(name: string, content: string, args: string[] = []) {
  await writeFile(join(repo, "scripts", `${name}.sh`), content, "utf8");
  const res = spawnSync("bash", [join(repo, "scripts", `${name}.sh`), ...args], {
    cwd: "/",
    env: { ...process.env, PATH: PATH(), HOME: "/home-should-not-expand" },
    encoding: "utf8",
  });
  return { code: res.status, stdout: res.stdout, stderr: res.stderr };
}

function command(overrides: Partial<OperationalCommand> = {}): OperationalCommand {
  return { name: "args", command: "printargs", description: "Print the argv", ...overrides };
}

describe("commandScript", () => {
  test("is strict bash that cds to the repo and execs the quoted argv with extra args", () => {
    const script = commandScript(command({ command: `curl -s "http://x/a b"` }));
    expect(script.startsWith("#!/usr/bin/env bash\nset -euo pipefail\n")).toBe(true);
    expect(script).toContain(`cd "$(dirname "$0")/.."\n`);
    expect(script.endsWith(`exec 'curl' '-s' 'http://x/a b' "$@"\n`)).toBe(true);
    expect(script).not.toContain("bash -c");
  });

  test("runs exactly the argv tokenizeCommand produces, with no shell expansion", async () => {
    const stub = `#!/bin/sh\nfor a in "$@"; do printf '[%s]\\n' "$a"; done\n`;
    await writeFile(join(repo, "bin", "printargs"), stub, { mode: 0o755 });
    const text = `printargs one "two words" '$HOME' * "it's" '$(id)' ;`;
    const res = await runScript("args", commandScript(command({ command: text })), [
      "extra",
      "with space",
    ]);
    const expected = [...tokenizeCommand(text).slice(1), "extra", "with space"];
    expect(res.code).toBe(0);
    expect(res.stdout).toBe(expected.map((arg) => `[${arg}]\n`).join(""));
  });

  test("runs from the repo root whatever the caller's directory", async () => {
    const res = await runScript("where", commandScript(command({ name: "where", command: "pwd" })));
    expect(res.stdout.trim()).toBe(repo);
  });

  test("passes the command's own exit code through", async () => {
    const res = await runScript("no", commandScript(command({ name: "no", command: "false" })));
    expect(res.code).toBe(1);
  });

  test("keeps a multi-line description on one comment line", () => {
    const script = commandScript(command({ description: "line one\nrm -rf /\r x" }));
    expect(script).toContain(`# Recipe "args": line one rm -rf /  x\n`);
    expect(script.split("\n").filter((line) => line.startsWith("rm"))).toEqual([]);
  });
});

async function writeResults(files: Record<string, string>): Promise<void> {
  await mkdir(join(repo, ".work", "results"), { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    await writeFile(join(repo, ".work", "results", name), content, "utf8");
  }
}

function record(component: string, state: string, ranAt = "2026-10-27T12:00:00.000Z"): string {
  return JSON.stringify({ component, state, ranAt, observed: [] });
}

describe("statusScript", () => {
  test("execs node with the constant view snippet after cd to the repo", () => {
    const script = statusScript();
    expect(script.startsWith("#!/usr/bin/env bash\nset -euo pipefail\n")).toBe(true);
    expect(script).toContain(`cd "$(dirname "$0")/.."\n`);
    expect(script).toContain(`exec node -e '${STATUS_VIEW_SNIPPET.replaceAll("'", "'\\''")}'`);
  });

  test("prints a clear line and exits 0 when there are no results", async () => {
    const res = await runScript("status", statusScript());
    expect(res).toEqual({ code: 0, stdout: `${NO_RESULTS_LINE}\n`, stderr: "" });
    await writeResults({ "notes.txt": "x" });
    expect((await runScript("status", statusScript())).stdout).toBe(`${NO_RESULTS_LINE}\n`);
  });

  test("prints one line per record, sorted by file name", async () => {
    await writeResults({
      "operational-interfaces.json": record("operational-interfaces", "blocked"),
      "local-validation.json": record("local-validation", "established"),
    });
    const res = await runScript("status", statusScript());
    expect(res.code).toBe(0);
    expect(res.stdout).toBe(
      "local-validation established 2026-10-27T12:00:00.000Z\n" +
        "operational-interfaces blocked 2026-10-27T12:00:00.000Z\n",
    );
  });

  test("names an unreadable record and exits 1", async () => {
    await writeResults({
      "a.json": "not json",
      "b.json": JSON.stringify({ component: "b", state: 1, ranAt: "x" }),
      "c.json": "[]",
      "d.json": record("d", "failed"),
    });
    const res = await runScript("status", statusScript());
    expect(res.code).toBe(1);
    expect(res.stdout).toBe(
      "a.json unreadable: not a result record\n" +
        "b.json unreadable: not a result record\n" +
        "c.json unreadable: not a result record\n" +
        "d failed 2026-10-27T12:00:00.000Z\n",
    );
  });

  test("flattens control characters so a record cannot add lines or escapes", async () => {
    await writeResults({ "x.json": record("x", "est\nablished\u001b[31m", "t\r") });
    const res = await runScript("status", statusScript());
    expect(res.stdout).toBe("x est ablished [31m t \n");
  });

  test("expectedViewLine predicts the view's line for every kind of file", async () => {
    const files: Record<string, string> = {
      "a.json": record("local-validation", "established"),
      "b.json": "{",
      "c.json": JSON.stringify({ component: "c", state: "x" }),
      "d.json": record("d\u0007", "not-established", " "),
      "e.json": "null",
      "f.json": `\uFEFF${record("f", "failed")}`,
    };
    await writeResults(files);
    const res = await runScript("status", statusScript());
    const predicted = Object.entries(files).map(([name, content]) =>
      expectedViewLine(name, content),
    );
    expect(res.stdout).toBe(predicted.map((line) => `${line}\n`).join(""));
  });
});

describe("justfile", () => {
  test("has one recipe per script, each only running that script", () => {
    const text = justfile([
      command({ name: "logs", description: "Show logs\nnow" }),
      command({ name: "changes", description: "List changes" }),
    ]);
    expect(text.startsWith(`${JUSTFILE_HEADER}\n`)).toBe(true);
    expect(text).toContain("\nset positional-arguments\n");
    for (const block of [
      `# Show logs now\nlogs *args:\n    bash scripts/logs.sh "$@"\n`,
      `# List changes\nchanges *args:\n    bash scripts/changes.sh "$@"\n`,
      "status:\n    bash scripts/status.sh\n",
      "lab-up:\n    bash scripts/lab-up.sh\n",
      "readiness:\n    bash scripts/readiness.sh\n",
      "stop:\n    bash scripts/stop.sh\n",
    ]) {
      expect(text).toContain(block);
    }
    const bodies = text.split("\n").filter((line) => line.startsWith("    "));
    expect(bodies.every((line) => /^ {4}bash scripts\/[a-z-]+\.sh( "\$@")?$/.test(line))).toBe(
      true,
    );
  });
});
