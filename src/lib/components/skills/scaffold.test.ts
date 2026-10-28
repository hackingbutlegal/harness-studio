import { describe, expect, test } from "vitest";

import { evalArgs, scaffoldFiles } from "@/lib/components/skills/scaffold";
import type { Settings } from "@/lib/components/skills/settings";

const SETTINGS: Settings = {
  name: "handoff-bundle",
  description: undefined,
  shouldTrigger: "Package this finding for review.",
  shouldNotTrigger: "Explain docker compose profiles.",
  maxCostUsd: 0.5,
  runs: 2,
};

function file(rel: string): string {
  const found = scaffoldFiles(SETTINGS, "SKILL BODY\n").find((f) => f.rel.endsWith(rel));
  if (found === undefined) throw new Error(`no scaffold file ending ${rel}`);
  return found.content;
}

describe("scaffoldFiles", () => {
  test("lays out a plugin with the skill, two prompts and two graders", () => {
    const rels = scaffoldFiles(SETTINGS, "x").map((f) => f.rel);
    expect(rels).toEqual([
      "skills-eval/plugin/.claude-plugin/plugin.json",
      "skills-eval/plugin/skills/handoff-bundle/SKILL.md",
      "skills-eval/plugin/evals/should-trigger/prompt.md",
      "skills-eval/plugin/evals/should-trigger/graders/skill-used.md",
      "skills-eval/plugin/evals/should-not-trigger/prompt.md",
      "skills-eval/plugin/evals/should-not-trigger/graders/skill-unused.md",
    ]);
  });

  test("names the plugin and copies the skill exactly", () => {
    expect(JSON.parse(file("plugin.json"))["name"]).toBe("harness-studio-skills-eval");
    expect(file("SKILL.md")).toBe("SKILL BODY\n");
  });

  test("puts each request in its prompt with only the Skill tool granted", () => {
    expect(file("should-trigger/prompt.md")).toBe(
      "---\nmax_turns: 3\nallowed_tools: [Skill]\n---\n\nPackage this finding for review.\n",
    );
    expect(file("should-not-trigger/prompt.md")).toContain("\nExplain docker compose profiles.\n");
  });

  test("the trigger grader matches the skill name, namespaced or not", () => {
    const grader = file("skill-used.md");
    expect(grader).toBe(
      "---\ntype: tool_used\ntool: Skill\n" +
        `input_match: '"skill"\\s*:\\s*"(?:[\\w-]+:)?handoff-bundle"'\n---\n`,
    );
    const pattern = /"skill"\s*:\s*"(?:[\w-]+:)?handoff-bundle"/;
    expect(pattern.test(JSON.stringify({ skill: "handoff-bundle" }))).toBe(true);
    expect(
      pattern.test(JSON.stringify({ skill: "harness-studio-skills-eval:handoff-bundle" })),
    ).toBe(true);
    expect(pattern.test(JSON.stringify({ skill: "handoff-bundles" }))).toBe(false);
  });

  test("the unrelated case asserts the Skill tool was used zero times", () => {
    expect(file("skill-unused.md")).toBe(
      "---\ntype: tool_used\ntool: Skill\nmin: 0\nmax: 0\n---\n",
    );
  });
});

describe("evalArgs", () => {
  test("is the documented command with ablation none and the cost ceiling", () => {
    expect(evalArgs(SETTINGS, { plugin: "/p", result: "/r.json" }, "haiku")).toEqual([
      "plugin",
      "eval",
      "/p",
      "--json",
      "/r.json",
      "--trust-plugin",
      "--no-publish",
      "--runs",
      "2",
      "--max-cost-usd",
      "0.5",
      "--ablation",
      "none",
      "--model",
      "haiku",
    ]);
  });
});
