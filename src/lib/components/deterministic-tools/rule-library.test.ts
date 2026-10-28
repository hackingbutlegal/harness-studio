import { describe, expect, test } from "vitest";

import { deterministicToolsConfigSchema } from "@/lib/components/deterministic-tools/config";
import { RULE_TEMPLATES, templateFor } from "@/lib/components/deterministic-tools/rule-library";

describe("RULE_TEMPLATES", () => {
  test("covers TypeScript, JavaScript, Python, C# and Go", () => {
    expect(RULE_TEMPLATES.map((t) => t.language)).toEqual([
      "TypeScript",
      "JavaScript",
      "Python",
      "C#",
      "Go",
    ]);
  });

  test.each(RULE_TEMPLATES.map((t) => [t.language, t] as const))(
    "%s template fills a valid config",
    (_language, t) => {
      const parsed = deterministicToolsConfigSchema.safeParse({
        question: t.question.replace("{path}", "src"),
        rule: {
          id: t.id,
          languages: [t.semgrepLanguage],
          patterns: t.patterns,
          message: t.message,
        },
        paths: ["src"],
        extensions: t.extensions,
        shouldMatch: t.shouldMatch,
        shouldNotMatch: t.shouldNotMatch,
      });
      expect(parsed.success).toBe(true);
    },
  );
});

describe("templateFor", () => {
  test("returns the first language that has a template", () => {
    expect(templateFor(["Ruby", "Python", "Go"])?.language).toBe("Python");
  });

  test("returns undefined when no language has one", () => {
    expect(templateFor(["Ruby", "Rust"])).toBeUndefined();
    expect(templateFor([])).toBeUndefined();
  });
});
