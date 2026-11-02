import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, test } from "vitest";

import { DEFAULT_DENY_PATTERNS } from "@/lib/components/hooks/config";
import { hookScript, scriptPath, shellQuote } from "@/lib/components/hooks/script";
import type { Settings } from "@/lib/components/hooks/settings";

type Ran = { code: number; stdout: string; stderr: string };

async function runScript(settings: Settings, cwd: string, stdin: string): Promise<Ran> {
  const rel = scriptPath(settings.job);
  await mkdir(join(cwd, "scripts/hooks"), { recursive: true });
  await writeFile(join(cwd, rel), hookScript(settings));
  return new Promise((resolve) => {
    const child = execFile("bash", [rel], { cwd, encoding: "utf8" }, (error, stdout, stderr) => {
      const code = error === null ? 0 : typeof error.code === "number" ? error.code : 99;
      resolve({ code, stdout, stderr });
    });
    child.stdin?.end(stdin);
  });
}

const tmp = () => mkdtemp(join(tmpdir(), "hs-script-"));
const bashCall = (command: string) =>
  JSON.stringify({ tool_name: "Bash", tool_input: { command } });

function control(denyPatterns: string[]): Settings {
  return { job: "control", denyPatterns, probeCommand: "sudo true" };
}

describe("control script with the default deny patterns", () => {
  const settings = control([...DEFAULT_DENY_PATTERNS]);

  test.each([
    "rm -rf d",
    "rm -fr d",
    "rm -Rf d",
    "rm -r -f d",
    "rm -f -r d",
    "rm --recursive --force d",
    "rm --force --recursive d",
    "git push origin main",
    "git -C . push",
    "git --no-pager push",
    "cd x && git push",
  ])("denies %s", async (command) => {
    expect((await runScript(settings, await tmp(), bashCall(command))).code).toBe(2);
  });

  test.each(["echo rm", "rmdir d", "rm -r d", "rm -f d", "git pull", "git commit -m 'fix push'"])(
    "allows %s",
    async (command) => {
      expect((await runScript(settings, await tmp(), bashCall(command))).code).toBe(0);
    },
  );
});

describe("control script", () => {
  const settings = control([String.raw`\bsudo\b`, String.raw`\bgit\s+push\b`]);

  test("denies a matching command with exit 2 and names the pattern on stderr", async () => {
    const ran = await runScript(settings, await tmp(), bashCall("sudo true"));
    expect(ran.code).toBe(2);
    expect(ran.stderr).toBe(
      String.raw`denied by harness-studio hooks (control): command matches \bsudo\b` + "\n",
    );
  });

  test("allows a command that matches no pattern", async () => {
    const ran = await runScript(settings, await tmp(), bashCall("echo hi"));
    expect(ran).toEqual({ code: 0, stdout: "", stderr: "" });
  });

  test("denies a later pattern", async () => {
    const ran = await runScript(settings, await tmp(), bashCall("git push origin feature"));
    expect(ran.code).toBe(2);
  });

  test("allows a call to another tool without looking at its input", async () => {
    const call = JSON.stringify({ tool_name: "Read", tool_input: { file_path: "sudo" } });
    expect((await runScript(settings, await tmp(), call)).code).toBe(0);
  });

  test("a pattern with quotes, dollar signs and backticks cannot break the script", async () => {
    const nasty = String.raw`echo "it's" \$HOME \$\(whoami\) \`id\``;
    const command = 'echo "it\'s" $HOME $(whoami) `id`';
    const denied = await runScript(control([nasty]), await tmp(), bashCall(command));
    expect(denied.code).toBe(2);
    expect(denied.stderr).toContain(nasty);
    const allowed = await runScript(control([nasty]), await tmp(), bashCall("echo hi"));
    expect(allowed.code).toBe(0);
  });

  test("a pattern holding a heredoc delimiter or a newline is still data", async () => {
    const odd = "HS_JS_END\nEOF";
    const ran = await runScript(control([odd]), await tmp(), bashCall("echo HS_JS_END\nEOF"));
    expect(ran.code).toBe(2);
  });

  test.each([
    ["input that is not JSON", "not json"],
    ["empty input", ""],
    ["a Bash call without a command", JSON.stringify({ tool_name: "Bash", tool_input: {} })],
  ])("denies with exit 2, never 1, on %s", async (_name, stdin) => {
    const ran = await runScript(settings, await tmp(), stdin);
    expect(ran.code).toBe(2);
    expect(ran.stderr).toContain("could not evaluate the command");
  });
});

describe("enrich script", () => {
  const settings: Settings = { job: "enrich", contextFile: "threads/index.md" };

  test("prints the header line and then the file", async () => {
    const dir = await tmp();
    await mkdir(join(dir, "threads"));
    await writeFile(join(dir, "threads/index.md"), "# Threads\nthread-one: open\n");
    const ran = await runScript(settings, dir, "{}");
    expect(ran).toEqual({
      code: 0,
      stdout: "harness-studio context: threads/index.md\n# Threads\nthread-one: open\n",
      stderr: "",
    });
  });

  test("says the file is missing and still exits 0", async () => {
    const ran = await runScript(settings, await tmp(), "{}");
    expect(ran).toEqual({
      code: 0,
      stdout: "harness-studio context: threads/index.md is missing\n",
      stderr: "",
    });
  });

  test("does not load a symlink", async () => {
    const dir = await tmp();
    await mkdir(join(dir, "threads"));
    await writeFile(join(dir, "secret.txt"), "secret\n");
    await symlink(join(dir, "secret.txt"), join(dir, "threads/index.md"));
    const ran = await runScript(settings, dir, "{}");
    expect(ran.code).toBe(0);
    expect(ran.stdout).toContain("is a symlink and was not loaded");
    expect(ran.stdout).not.toContain("secret\n");
  });

  test("a path with quotes and dollar signs is read literally", async () => {
    const file = `notes/it's $HOME "x".md`;
    const dir = await tmp();
    await mkdir(join(dir, "notes"));
    await writeFile(join(dir, file), "body\n");
    const ran = await runScript({ job: "enrich", contextFile: file }, dir, "{}");
    expect(ran.stdout).toBe(`harness-studio context: ${file}\nbody\n`);
  });
});

describe("observe script", () => {
  const settings: Settings = { job: "observe", logFile: ".work/hooks/observed.jsonl" };
  const payload = JSON.stringify({
    hook_event_name: "PostToolUse",
    tool_name: "Bash",
    tool_use_id: "toolu_1",
    cwd: "/repo",
    duration_ms: 12,
  });

  test("creates the directory and appends one JSON line per call", async () => {
    const dir = await tmp();
    expect((await runScript(settings, dir, payload)).code).toBe(0);
    expect((await runScript(settings, dir, payload)).code).toBe(0);
    const lines = (await readFile(join(dir, settings.logFile), "utf8")).trimEnd().split("\n");
    expect(lines).toHaveLength(2);
    const first = JSON.parse(lines[0] ?? "") as Record<string, unknown>;
    expect(first).toMatchObject({
      event: "PostToolUse",
      tool_name: "Bash",
      tool_use_id: "toolu_1",
      cwd: "/repo",
      duration_ms: 12,
    });
    expect(typeof first["ts"]).toBe("string");
  });

  test("records null for fields the payload lacks", async () => {
    const dir = await tmp();
    await runScript(settings, dir, "{}");
    const line = JSON.parse(await readFile(join(dir, settings.logFile), "utf8")) as unknown;
    expect(line).toMatchObject({ tool_use_id: null, duration_ms: null });
  });

  test("refuses a symlinked directory, writes nothing there and exits 0", async () => {
    const dir = await tmp();
    const outside = await tmp();
    await mkdir(join(dir, ".work"));
    await symlink(outside, join(dir, ".work/hooks"));
    const ran = await runScript(settings, dir, payload);
    expect(ran.code).toBe(0);
    expect(ran.stderr).toContain("is a symlink; nothing was recorded");
    await expect(readFile(join(outside, "observed.jsonl"), "utf8")).rejects.toThrow();
  });

  test("refuses a symlinked log file", async () => {
    const dir = await tmp();
    const target = join(await tmp(), "elsewhere.jsonl");
    await mkdir(join(dir, ".work/hooks"), { recursive: true });
    await symlink(target, join(dir, settings.logFile));
    const ran = await runScript(settings, dir, payload);
    expect(ran.code).toBe(0);
    await expect(readFile(target, "utf8")).rejects.toThrow();
  });

  test("input that is not JSON is a note on stderr and exit 0", async () => {
    const ran = await runScript(settings, await tmp(), "garbage");
    expect(ran.code).toBe(0);
    expect(ran.stderr).toContain("nothing was recorded");
  });

  test("an unwritable log path is a note on stderr and exit 0", async () => {
    const dir = await tmp();
    await mkdir(join(dir, ".work/hooks/observed.jsonl"), { recursive: true });
    const ran = await runScript(settings, dir, payload);
    expect(ran.code).toBe(0);
    expect(ran.stderr).toContain("nothing was recorded");
  });
});

describe("shellQuote", () => {
  test("wraps in single quotes and escapes embedded ones", () => {
    expect(shellQuote("it's $x")).toBe(`'it'\\''s $x'`);
  });
});

describe("handoff script", () => {
  const settings: Settings = { job: "handoff", handoffDir: "handoffs" };
  const stop = (sessionId: string, active = false) =>
    JSON.stringify({ hook_event_name: "Stop", session_id: sessionId, stop_hook_active: active });

  test("blocks the first stop with exit 2, naming the path and the sections", async () => {
    const ran = await runScript(settings, await tmp(), stop("abc-123"));
    expect(ran.code).toBe(2);
    expect(ran.stderr).toContain(
      "write the session handoff to handoffs/abc-123.md with these sections:",
    );
    for (const section of [
      "# Session handoff",
      "## Done",
      "## Verification evidence",
      "## Open questions",
      "## Next step",
    ]) {
      expect(ran.stderr).toContain(section);
    }
    expect(ran.stderr.endsWith("Then end again.\n")).toBe(true);
  });

  test("allows the stop once the session's file exists with content", async () => {
    const dir = await tmp();
    await mkdir(join(dir, "handoffs"));
    await writeFile(join(dir, "handoffs/abc-123.md"), "# Session handoff\n");
    expect(await runScript(settings, dir, stop("abc-123"))).toEqual({
      code: 0,
      stdout: "",
      stderr: "",
    });
  });

  test("still blocks when the file is empty or belongs to another session", async () => {
    const dir = await tmp();
    await mkdir(join(dir, "handoffs"));
    await writeFile(join(dir, "handoffs/abc-123.md"), "");
    await writeFile(join(dir, "handoffs/other.md"), "# Session handoff\n");
    expect((await runScript(settings, dir, stop("abc-123"))).code).toBe(2);
  });

  test("does not accept a symlink as the handoff", async () => {
    const dir = await tmp();
    await mkdir(join(dir, "handoffs"));
    await writeFile(join(dir, "real.md"), "# Session handoff\n");
    await symlink(join(dir, "real.md"), join(dir, "handoffs/abc-123.md"));
    const ran = await runScript(settings, dir, stop("abc-123"));
    expect(ran.code).toBe(2);
    expect(ran.stderr).toContain("is a symlink and is not accepted");
  });

  test("always allows the second stop of a turn", async () => {
    const ran = await runScript(settings, await tmp(), stop("abc-123", true));
    expect(ran).toEqual({ code: 0, stdout: "", stderr: "" });
  });

  test("ignores another event", async () => {
    const other = JSON.stringify({ hook_event_name: "SessionEnd", session_id: "abc-123" });
    expect(await runScript(settings, await tmp(), other)).toEqual({
      code: 0,
      stdout: "",
      stderr: "",
    });
  });

  test.each([
    ["input that is not JSON", "not json"],
    ["empty input", ""],
    ["a stop without a session id", JSON.stringify({ hook_event_name: "Stop" })],
    ["a session id with a path in it", stop("../../etc/passwd")],
  ])("lets the session end with a note on %s, never a block", async (_name, stdin) => {
    const ran = await runScript(settings, await tmp(), stdin);
    expect(ran.code).toBe(0);
    expect(ran.stderr).toContain("could not evaluate the stop");
  });

  test("a directory with quotes cannot break the script", async () => {
    const dir = await tmp();
    const odd = "hand'offs";
    await mkdir(join(dir, odd));
    await writeFile(join(dir, odd, "abc-123.md"), "x\n");
    const ran = await runScript({ job: "handoff", handoffDir: odd }, dir, stop("abc-123"));
    expect(ran.code).toBe(0);
  });
});
