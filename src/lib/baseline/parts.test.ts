import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import type { AgentRunResult } from "@/lib/agent/types";
import { progressFrom } from "@/lib/baseline/capture";
import { harnessSettings, pathsRead } from "@/lib/baseline/compare";
import { markerBlocks } from "@/lib/baseline/inventory";
import { listRepoDir } from "@/lib/baseline/list-dir";
import { comparisonFile, COMPARISON_NAME } from "@/lib/baseline/record";
import { diffFields, renderResponse, surveyPrompt } from "@/lib/baseline/survey";

describe("markerBlocks", () => {
  test("lists well-formed blocks once and skips malformed ones", () => {
    const block = (n: string) => `<!-- harness-studio:${n} -->\nx\n<!-- /harness-studio:${n} -->`;
    const text = [block("hooks"), block("memory"), "<!-- harness-studio:bad -->"].join("\n");
    expect(markerBlocks(text)).toEqual(["hooks", "memory"]);
    expect(markerBlocks(`${block("a")}\n${block("a")}`)).toEqual([]);
    expect(markerBlocks("")).toEqual([]);
  });
});

describe("harnessSettings", () => {
  test("passes only the hooks key of a valid file", () => {
    const hooks = { Stop: [{ hooks: [{ type: "command", command: "true" }] }] };
    const text = JSON.stringify({ hooks, env: { A: "1" } });
    expect(harnessSettings(text, "s.json")).toEqual({
      settings: { hooks },
      used: "the hooks from s.json",
    });
  });

  test.each([
    [null, "none: s.json does not exist"],
    ["{", "none: s.json is unreadable (settings file is not valid JSON)"],
    ["{}", "none: s.json configures no hooks"],
  ])("uses no settings for %j", (text, used) => {
    expect(harnessSettings(text, "s.json")).toEqual({ used });
  });

  test("uses no settings when the hooks do not validate", () => {
    const result = harnessSettings('{"hooks":{"Stop":1}}', "s.json");
    expect(result.settings).toBeUndefined();
    expect(result.used).toMatch(/^none: the hooks in s\.json are invalid \(/);
  });
});

describe("pathsRead", () => {
  const result = (inputs: unknown[]) =>
    ({
      toolCalls: inputs.map((input, i) => ({
        toolUseId: `t${i}`,
        name: "Read",
        input,
        model: "m",
      })),
    }) as unknown as AgentRunResult;

  test("normalizes absolute and ./ paths and ignores calls without a path", () => {
    const paths = pathsRead(
      "/repo",
      result([
        { file_path: "/repo/threads/index.md" },
        { path: "./scripts" },
        { pattern: "*.ts" },
        null,
        { file_path: "" },
      ]),
    );
    expect(paths).toEqual(["threads/index.md", "scripts"]);
  });
});

describe("progressFrom", () => {
  test("emits one event per tool call and ignores other lines", () => {
    const events: string[] = [];
    const onLine = progressFrom((m) => events.push(m));
    onLine("not json");
    onLine(JSON.stringify({ type: "system", subtype: "init" }));
    onLine("null");
    onLine(
      JSON.stringify({
        type: "assistant",
        message: { content: [{ type: "text" }, { type: "tool_use", name: "Grep" }] },
      }),
    );
    expect(events).toEqual(["tool call: Grep"]);
  });
});

describe("survey", () => {
  test("the prompt names the task and the read-only limits", () => {
    const prompt = surveyPrompt("audit the parser");
    expect(prompt).toContain("Task: audit the parser");
    expect(prompt).toContain("Keep observations, interpretations and open questions separate");
  });

  test("renders missing fields as none and falls back to the result text", () => {
    const md = renderResponse(null, "plain answer");
    expect(md).toContain("## What it is\n\n- (none)");
    expect(md).toContain("## Result text\n\nplain answer");
    expect(renderResponse({ observed: ["a", 3] }, "x")).toContain("## Observed\n\n- a\n");
    expect(renderResponse({}, "x")).not.toContain("Result text");
  });

  test("diffs fields by count and content", () => {
    const diff = diffFields(
      { what_it_is: "a", observed: ["x"] },
      { what_it_is: "", observed: ["x"] },
    );
    expect(diff.find((d) => d.field === "what_it_is")).toEqual({
      field: "what_it_is",
      baseline_count: 1,
      harnessed_count: 0,
      same: false,
    });
    expect(diff.find((d) => d.field === "observed")?.same).toBe(true);
    expect(diffFields(null, "text").every((d) => d.same && d.baseline_count === 0)).toBe(true);
  });
});

describe("comparisonFile", () => {
  test("makes a file name the reader recognizes", () => {
    const rel = comparisonFile("2026-10-27T12:00:00.000Z");
    expect(rel).toBe(".work/baseline/comparison-2026-10-27T12-00-00.000Z.json");
    expect(COMPARISON_NAME.test(rel.split("/").at(-1) ?? "")).toBe(true);
    expect(COMPARISON_NAME.test("comparison-../x.json")).toBe(false);
  });
});

describe("listRepoDir", () => {
  let repo: string;

  beforeEach(async () => {
    repo = await realpath(await mkdtemp(join(tmpdir(), "hs-listdir-")));
  });

  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  test("lists sorted names, null for a missing dir, and refuses a symlink", async () => {
    await mkdir(join(repo, "d/b"), { recursive: true });
    await mkdir(join(repo, "d/a"));
    expect(await listRepoDir(repo, "d")).toEqual(["a", "b"]);
    expect(await listRepoDir(repo, "missing")).toBeNull();
    await symlink(join(repo, "d"), join(repo, "link"));
    await expect(listRepoDir(repo, "link")).rejects.toThrow(/symlink/);
    await expect(listRepoDir(repo, "../x")).rejects.toThrow();
  });
});
