import { describe, expect, test } from "vitest";

import type { TargetConfig } from "@/lib/config/target-config";
import { hasSavedSettings, settingsOf, withSettings } from "@/lib/config/component-settings";
import {
  diffLineKind,
  editorText,
  parsePastedSettings,
  parseSettingsText,
  shortTime,
  startsFromExample,
} from "@/ui/settings";

const CONFIG: TargetConfig = {
  id: "t",
  repoPath: "/repo",
  studioPath: "/repo_studio",
  usage: "run-from-studio",
  label: "T",
  task: "task",
  agentInstructionFile: "CLAUDE.md",
  hooksFile: ".claude/settings.local.json",
  orchestration: { adapter: "no-runtime", handle: {} },
  readiness: [{ kind: "tool", run: { command: "curl --version" } }],
  commandAllowlist: [],
  containerEngine: "docker",
};

describe("settingsOf and withSettings", () => {
  test("Local Validation edits the readiness probes", () => {
    expect(settingsOf(CONFIG, "local-validation")).toBe(CONFIG.readiness);
    expect(withSettings(CONFIG, "local-validation", undefined)).toMatchObject({ readiness: [] });
  });

  test("other components edit their entry under components and leave the rest alone", () => {
    const value = { question: "q" };
    const next = withSettings(CONFIG, "external-integrations", value);
    expect(next["components"]).toEqual({ "external-integrations": value });
    expect(next["readiness"]).toBe(CONFIG.readiness);
    const back = withSettings(next as TargetConfig, "external-integrations", undefined);
    expect("components" in back).toBe(false);
    expect(settingsOf(CONFIG, "external-integrations")).toBeUndefined();
  });
});

describe("diffLineKind", () => {
  test.each([
    ["+++ b/x", "meta"],
    ["--- a/x", "meta"],
    ["@@ -1 +1 @@", "meta"],
    ["Index: x", "meta"],
    ["+added", "add"],
    ["-removed", "del"],
    [" same", "context"],
  ])("%j is %s", (line, kind) => {
    expect(diffLineKind(line)).toBe(kind);
  });
});

describe("shortTime", () => {
  test("shortens an ISO timestamp to minutes in UTC", () => {
    expect(shortTime("2026-10-27T23:06:22.218Z")).toBe("2026-10-27 23:06 UTC");
  });

  test("leaves text that is not a date unchanged", () => {
    expect(shortTime("never")).toBe("never");
  });
});

describe("editorText and startsFromExample", () => {
  const example = [{ kind: "tool" }];

  test("shows the example when nothing is saved", () => {
    expect(editorText(undefined, example)).toBe(JSON.stringify(example, null, 2));
    expect(startsFromExample(undefined, example)).toBe(true);
  });

  test("treats an empty readiness list as nothing saved", () => {
    expect(editorText([], example)).toBe(JSON.stringify(example, null, 2));
    expect(startsFromExample([], example)).toBe(true);
  });

  test("keeps saved settings even when an example exists", () => {
    const saved = { question: "q" };
    expect(editorText(saved, example)).toBe(JSON.stringify(saved, null, 2));
    expect(startsFromExample(saved, example)).toBe(false);
  });

  test("is blank when there is neither saved settings nor an example", () => {
    expect(editorText(undefined, undefined)).toBe("");
    expect(startsFromExample(undefined, undefined)).toBe(false);
  });
});

describe("parseSettingsText", () => {
  test("parses JSON and treats blank text as no settings", () => {
    expect(parseSettingsText('{"a": 1}')).toEqual({ ok: true, value: { a: 1 } });
    expect(parseSettingsText("  \n")).toEqual({ ok: true, value: undefined });
  });

  test("reports line and column of a syntax error", () => {
    const result = parseSettingsText('{\n  "a": 1,\n  "b" 2\n}');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toMatch(/^Not valid JSON at line 3, column \d+:/);
  });

  test("reports a truncated document as not valid JSON", () => {
    const truncated = parseSettingsText("{");
    expect(truncated.ok).toBe(false);
    if (!truncated.ok) expect(truncated.message).toMatch(/^Not valid JSON/);
  });
});

describe("hasSavedSettings", () => {
  test("is false for nothing and for an empty list", () => {
    expect(hasSavedSettings(undefined)).toBe(false);
    expect(hasSavedSettings([])).toBe(false);
  });

  test("is true for an object, a non-empty list and an empty object", () => {
    expect(hasSavedSettings({ a: 1 })).toBe(true);
    expect(hasSavedSettings([{ name: "x" }])).toBe(true);
    expect(hasSavedSettings({})).toBe(true);
  });
});

describe("parsePastedSettings", () => {
  test("accepts bare settings, an envelope, and a fenced reply", () => {
    expect(parsePastedSettings('{"commands": []}')).toEqual({
      ok: true,
      value: { commands: [] },
      notes: null,
    });
    const envelope =
      '{"settings": {"a": 1}, "observed": ["x"], "assumptions": [], "open_questions": []}';
    expect(parsePastedSettings(envelope)).toEqual({
      ok: true,
      value: { a: 1 },
      notes: { observed: ["x"], assumptions: [], open_questions: [] },
    });
    expect(parsePastedSettings("```json\n" + envelope + "\n```\n")).toMatchObject({
      ok: true,
      value: { a: 1 },
    });
    expect(parsePastedSettings("```\n[1]\n```")).toEqual({ ok: true, value: [1], notes: null });
  });

  test("keeps the parser's error message and blank handling", () => {
    expect(parsePastedSettings("   ")).toEqual({ ok: true, value: undefined, notes: null });
    const bad = parsePastedSettings("```json\n{oops}\n```");
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.message).toMatch(/^Not valid JSON/);
  });
});
