import { mkdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

import { ledgerAppendScript } from "@/lib/components/telemetry/script";
import { readSettings } from "@/lib/components/telemetry/settings";
import {
  build,
  cfgFor,
  newRepo,
  put,
  runScript,
  SETTINGS,
  slurp,
  studioOf,
} from "@/lib/components/telemetry/test-world";

const WRITER = "scripts/hooks/ledger-append.sh";
const LEDGER = ".work/telemetry/ledger.jsonl";

/** Builds the component and returns the studio folder, where the scripts and the ledger live. */
async function builtRepo(redactPatterns = SETTINGS.redactPatterns): Promise<string> {
  const repo = await newRepo();
  const entry = { ...SETTINGS, ...(redactPatterns === undefined ? {} : { redactPatterns }) };
  await build(repo, cfgFor(repo, entry));
  return studioOf(repo);
}

function post(extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    session_id: "s1",
    cwd: "/work",
    hook_event_name: "PostToolUse",
    tool_name: "Bash",
    tool_use_id: "toolu_1",
    tool_input: { command: "echo hi", description: "say hi" },
    tool_response: { stdout: "hi\n", stderr: "", interrupted: false },
    duration_ms: 21,
    ...extra,
  });
}

async function lines(repo: string): Promise<Record<string, unknown>[]> {
  const text = (await slurp(repo, LEDGER)) ?? "";
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line));
}

async function writeOne(repo: string, payload: string, env = {}): Promise<string> {
  const result = await runScript(repo, [WRITER], payload, env);
  expect(result.code).toBe(0);
  expect(result.stdout).toBe("");
  return (await slurp(repo, LEDGER)) ?? "";
}

async function stored(payload: Record<string, unknown>, env = {}): Promise<string> {
  const repo = await builtRepo();
  return writeOne(repo, post(payload), env);
}

describe("ledger-append.sh lines", () => {
  test("appends one line with the documented fields and drops the rest of tool_input", async () => {
    const repo = await builtRepo();
    await writeOne(repo, post());
    const [line] = await lines(repo);
    expect(line).toMatchObject({
      event: "PostToolUse",
      session_id: "s1",
      cwd: "/work",
      tool_name: "Bash",
      tool_use_id: "toolu_1",
      tool_input: { command: "echo hi" },
      tool_response_excerpt: "hi\n",
      duration_ms: 21,
    });
    expect(Date.parse(String(line?.["ts"]))).not.toBeNaN();
    expect(line).not.toHaveProperty("prompt_excerpt");
  });

  test("keeps command, file_path and url, each cut to 500 characters", async () => {
    const repo = await builtRepo();
    const long = "x".repeat(900);
    await writeOne(
      repo,
      post({ tool_input: { command: long, file_path: long, url: long, other: "dropped" } }),
    );
    const [line] = await lines(repo);
    expect(line?.["tool_input"]).toEqual({
      command: "x".repeat(500),
      file_path: "x".repeat(500),
      url: "x".repeat(500),
    });
  });

  test("cuts the response excerpt to 300 characters, from stdout, else from content", async () => {
    const repo = await builtRepo();
    await writeOne(repo, post({ tool_response: { stdout: "y".repeat(700) } }));
    await writeOne(repo, post({ tool_response: { stdout: "", content: "from content" } }));
    await writeOne(repo, post({ tool_response: { content: [{ text: "a" }, { text: "b" }] } }));
    await writeOne(repo, post({ tool_response: { nothing: true } }));
    const all = await lines(repo);
    expect(all[0]?.["tool_response_excerpt"]).toBe("y".repeat(300));
    expect(all[1]?.["tool_response_excerpt"]).toBe("from content");
    expect(all[2]?.["tool_response_excerpt"]).toBe("ab");
    expect(all[3]).not.toHaveProperty("tool_response_excerpt");
  });

  test("records a prompt excerpt of 200 characters for UserPromptSubmit only", async () => {
    const repo = await builtRepo();
    const base = { session_id: "s1", cwd: "/work", prompt: "p".repeat(500) };
    await writeOne(repo, JSON.stringify({ ...base, hook_event_name: "UserPromptSubmit" }));
    await writeOne(repo, JSON.stringify({ ...base, hook_event_name: "Stop" }));
    const [prompt, stop] = await lines(repo);
    expect(prompt?.["prompt_excerpt"]).toBe("p".repeat(200));
    expect(stop).not.toHaveProperty("prompt_excerpt");
    expect(stop).not.toHaveProperty("tool_name");
  });

  test("keeps a multi-line command on one ledger line", async () => {
    const repo = await builtRepo();
    const text = await writeOne(repo, post({ tool_input: { command: "echo a\necho b" } }));
    expect(text.trimEnd().split("\n")).toHaveLength(1);
    expect((await lines(repo))[0]?.["tool_input"]).toEqual({ command: "echo a\necho b" });
  });

  test("creates .work/telemetry under the repo that holds the script, whatever the cwd", async () => {
    const repo = await builtRepo();
    const elsewhere = await newRepo();
    const result = await runScript(elsewhere, [join(repo, WRITER)], post());
    expect(result.code).toBe(0);
    expect(await slurp(repo, LEDGER)).toContain('"toolu_1"');
    expect(await slurp(elsewhere, LEDGER)).toBeNull();
  });

  test("keeps every line whole under concurrent appends", async () => {
    const repo = await builtRepo();
    const runs = Array.from({ length: 12 }, (_, i) =>
      runScript(repo, [WRITER], post({ tool_use_id: `toolu_${i}` })),
    );
    for (const result of await Promise.all(runs)) expect(result.code).toBe(0);
    const all = await lines(repo);
    expect(all.map((line) => line["tool_use_id"]).sort()).toEqual(
      Array.from({ length: 12 }, (_, i) => `toolu_${i}`).sort(),
    );
  });
});

describe("ledger-append.sh redaction", () => {
  test("masks Authorization and Cookie header values and keeps the header names", async () => {
    const text = await stored({
      tool_response: {
        stdout:
          "Authorization: Bearer abc123\nCookie: sid=s3cret; theme=dark\nSet-Cookie: a=b\nproxy-authorization: Basic Zm9v",
      },
    });
    for (const secret of ["abc123", "s3cret", "theme=dark", "a=b", "Zm9v"]) {
      expect(text).not.toContain(secret);
    }
    expect(text).toContain("Authorization: [redacted]");
    expect(text).toContain("Cookie: [redacted]");
  });

  test("masks a header inside a quoted curl command without eating the URL", async () => {
    const text = await stored({
      tool_input: { command: "curl -H 'Authorization: Bearer abc123' https://example.test/x" },
    });
    expect(text).not.toContain("abc123");
    expect(text).toContain("https://example.test/x");
  });

  test("masks a bare Bearer token", async () => {
    const text = await stored({
      tool_response: { stdout: "token is Bearer eyJhbGci.abc-123_x done" },
    });
    expect(text).not.toContain("eyJhbGci");
    expect(text).toContain("Bearer [redacted] done");
  });

  test("masks password values in the =, : and JSON forms", async () => {
    const text = await stored({
      tool_response: {
        stdout: 'password=hunter2 passwd: letmein {"password": "p w d"} password="two words"',
      },
    });
    for (const secret of ["hunter2", "letmein", "p w d", "two words"]) {
      expect(text).not.toContain(secret);
    }
    expect(text).toContain("password=[redacted]");
  });
});

describe("ledger-append.sh redaction, other sources", () => {
  test("masks a configured pattern wherever it matches", async () => {
    const text = await stored({
      tool_input: { command: "export KEY=AKIAABCDEFGHIJKLMNOP" },
      tool_response: { stdout: "again AKIAABCDEFGHIJKLMNOP" },
    });
    expect(text).not.toContain("AKIAABCDEFGHIJKLMNOP");
    expect(text.match(/\[redacted\]/g)).toHaveLength(2);
  });

  test("masks the value of every variable named in HARNESS_REDACT_ENV", async () => {
    const env = {
      HARNESS_REDACT_ENV: "DB_URL, API_SECRET ,MISSING",
      DB_URL: "postgres://u:pw@h/db",
      API_SECRET: "s3cr3t-value",
    };
    const text = await stored(
      { tool_response: { stdout: "using postgres://u:pw@h/db and s3cr3t-value" } },
      env,
    );
    expect(text).not.toContain("postgres://u:pw@h/db");
    expect(text).not.toContain("s3cr3t-value");
    expect(text).toContain("using [redacted] and [redacted]");
  });

  test("leaves values shorter than four characters alone, so a short value does not shred the line", async () => {
    const text = await stored(
      { tool_response: { stdout: "level 1 ok" } },
      { HARNESS_REDACT_ENV: "LEVEL", LEVEL: "1" },
    );
    expect(text).toContain("level 1 ok");
  });

  test("masks a secret that straddles the response cut", async () => {
    const stdout = `${"z".repeat(290)}password=hunter2supersecret`;
    const text = await stored({ tool_response: { stdout } });
    expect(text).not.toContain("hunter2");
    expect(text).not.toContain("supersecret");
  });

  test("masks secrets in the prompt excerpt", async () => {
    const repo = await builtRepo();
    const payload = JSON.stringify({
      hook_event_name: "UserPromptSubmit",
      prompt: "use password=hunter2 please",
    });
    expect(await writeOne(repo, payload)).not.toContain("hunter2");
  });

  test("embeds patterns as data: a pattern holding shell and quote characters works", async () => {
    const repo = await builtRepo(["'; touch pwned #", "\\$\\(whoami\\)", "EOF"]);
    const text = await writeOne(
      repo,
      post({ tool_response: { stdout: "a '; touch pwned # b $(whoami) c" } }),
    );
    expect(text).toContain("a [redacted] b [redacted] c");
    expect(await slurp(repo, "pwned")).toBeNull();
  });

  test("writes no line when a pattern cannot compile, rather than risk an unmasked line", async () => {
    const repo = await builtRepo();
    const settings = readSettings(cfgFor(repo, { ...SETTINGS, redactPatterns: ["ok"] }));
    if (settings === undefined) throw new Error("settings");
    await put(repo, { [WRITER]: ledgerAppendScript({ ...settings, redactPatterns: ["("] }) });
    const result = await runScript(repo, [WRITER], post());
    expect(result.code).toBe(0);
    expect(result.stderr).toContain("telemetry:");
    expect(await slurp(repo, LEDGER)).toBeNull();
  });
});

describe("ledger-append.sh never blocks", () => {
  test.each([
    ["malformed JSON", "{nope", "not a JSON hook payload"],
    ["empty stdin", "", "not a JSON hook payload"],
    ["a JSON array", "[1]", "not an object"],
    ["a JSON string", '"x"', "not an object"],
  ])("exits 0 with a stderr note and no line on %s", async (_name, stdin, note) => {
    const repo = await builtRepo();
    const result = await runScript(repo, [WRITER], stdin);
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(
      `telemetry: stdin ${note.includes("JSON hook") ? "is" : "JSON is"}`,
    );
    expect(await slurp(repo, LEDGER)).toBeNull();
  });

  test("refuses a symlinked ledger, leaves its target alone and exits 0", async () => {
    const repo = await builtRepo();
    const outside = await newRepo({ "target.jsonl": "untouched\n" });
    await mkdir(join(repo, ".work/telemetry"), { recursive: true });
    await symlink(join(outside, "target.jsonl"), join(repo, LEDGER));
    const result = await runScript(repo, [WRITER], post());
    expect(result.code).toBe(0);
    expect(result.stderr).toContain("refusing to write through symlink");
    expect(await slurp(outside, "target.jsonl")).toBe("untouched\n");
  });

  test("refuses a dangling symlinked ledger without creating its target", async () => {
    const repo = await builtRepo();
    const outside = await newRepo();
    await mkdir(join(repo, ".work/telemetry"), { recursive: true });
    await symlink(join(outside, "new.jsonl"), join(repo, LEDGER));
    const result = await runScript(repo, [WRITER], post());
    expect(result.code).toBe(0);
    expect(result.stderr).toContain("refusing to write through symlink");
    expect(await slurp(outside, "new.jsonl")).toBeNull();
  });

  test("refuses a symlinked .work directory", async () => {
    const repo = await builtRepo();
    const outside = await newRepo();
    await rm(join(repo, ".work"), { recursive: true });
    await symlink(outside, join(repo, ".work"));
    const result = await runScript(repo, [WRITER], post());
    expect(result.code).toBe(0);
    expect(result.stderr).toContain("refusing to write through symlink");
    expect(await slurp(outside, "telemetry/ledger.jsonl")).toBeNull();
  });

  test("exits 0 with a note when node is not on PATH", async () => {
    const repo = await builtRepo();
    const result = await runScript(repo, [WRITER], post(), { PATH: "/nonexistent" });
    expect(result.code).toBe(0);
    expect(result.stderr).toContain("telemetry:");
    expect(await slurp(repo, LEDGER)).toBeNull();
  });

  test("writes to the ledger path given as the first argument", async () => {
    const repo = await builtRepo();
    const result = await runScript(repo, [WRITER, join(repo, "probe.jsonl")], post());
    expect(result.code).toBe(0);
    expect(await slurp(repo, "probe.jsonl")).toContain("toolu_1");
    expect(await slurp(repo, LEDGER)).toBeNull();
  });

  test("creates a new ledger readable by its owner only", async () => {
    const repo = await builtRepo();
    await writeOne(repo, post());
    expect((await stat(join(repo, LEDGER))).mode & 0o077).toBe(0);
  });
});

describe("decision.sh", () => {
  const DECISION = "scripts/decision.sh";

  test("appends a Decision line with what and why", async () => {
    const repo = await builtRepo();
    const result = await runScript(repo, [DECISION, "use grep", "faster than a parser"], "");
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("");
    const [line] = await lines(repo);
    expect(line).toMatchObject({
      event: "Decision",
      what: "use grep",
      why: "faster than a parser",
    });
    expect(Object.keys(line ?? {}).sort()).toEqual(["event", "ts", "what", "why"]);
  });

  test("redacts the same way and cuts each field to 500 characters", async () => {
    const repo = await builtRepo();
    await runScript(
      repo,
      [DECISION, `skip login, password=hunter2 ${"w".repeat(900)}`, "Bearer abc123"],
      "",
    );
    const text = (await slurp(repo, LEDGER)) ?? "";
    expect(text).not.toContain("hunter2");
    expect(text).not.toContain("abc123");
    const [line] = await lines(repo);
    expect(String(line?.["what"]).length).toBeLessThanOrEqual(500);
  });

  test("passes quotes and shell characters through as data", async () => {
    const repo = await builtRepo();
    await runScript(repo, [DECISION, `it's "quoted" $(whoami) \`id\``, "because; reasons"], "");
    const [line] = await lines(repo);
    expect(line?.["what"]).toBe(`it's "quoted" $(whoami) \`id\``);
  });

  test.each([[[]], [["only one"]], [["", "why"]], [["what", ""]], [["a", "b", "c"]]])(
    "exits 2 with usage and writes nothing for arguments %j",
    async (args) => {
      const repo = await builtRepo();
      const result = await runScript(repo, [DECISION, ...args], "");
      expect(result.code).toBe(2);
      expect(result.stderr).toContain("usage: bash scripts/decision.sh");
      expect(await slurp(repo, LEDGER)).toBeNull();
    },
  );

  test("still exits 0 and reports on stderr when the ledger is a symlink", async () => {
    const repo = await builtRepo();
    await mkdir(join(repo, ".work/telemetry"), { recursive: true });
    await writeFile(join(repo, "elsewhere"), "");
    await symlink(join(repo, "elsewhere"), join(repo, LEDGER));
    const result = await runScript(repo, [DECISION, "a", "b"], "");
    expect(result.code).toBe(0);
    expect(result.stderr).toContain("refusing to write through symlink");
    expect(await slurp(repo, "elsewhere")).toBe("");
  });
});
