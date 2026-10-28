import { describe, expect, test } from "vitest";

import { BadRequestError } from "@/lib/api/errors";
import { MAX_DESCRIPTION_CHARS } from "@/lib/components/skills/config";
import {
  DEFAULT_DESCRIPTION,
  instructionBody,
  skillMarkdown,
  skillPath,
  validateFrontmatter,
} from "@/lib/components/skills/skill";
import type { Settings } from "@/lib/components/skills/settings";

const SETTINGS: Settings = {
  name: "handoff-bundle",
  description: undefined,
  shouldTrigger: "a",
  shouldNotTrigger: "b",
  maxCostUsd: 2,
  runs: 1,
};

function frontmatter(markdown: string): Record<string, string> {
  const [, block] = markdown.split("---\n");
  const fields: Record<string, string> = {};
  for (const line of (block ?? "").trim().split("\n")) {
    const colon = line.indexOf(": ");
    fields[line.slice(0, colon)] = line.slice(colon + 2);
  }
  return fields;
}

describe("validateFrontmatter", () => {
  test.each(["Handoff", "-lead", "trail-", "has space", "under_score", "", "a".repeat(65)])(
    "refuses the name %j with a fix",
    (name) => {
      expect(() => validateFrontmatter(name, "ok")).toThrow(BadRequestError);
      expect(() => validateFrontmatter(name, "ok")).toThrow(/lowercase letters, digits or hyphens/);
    },
  );

  test("accepts 1 and 64 character names", () => {
    expect(() => validateFrontmatter("a", "ok")).not.toThrow();
    expect(() => validateFrontmatter("a".repeat(64), "ok")).not.toThrow();
  });

  test("refuses a description over the spec limit, naming its length", () => {
    const long = "x".repeat(MAX_DESCRIPTION_CHARS + 1);
    expect(() => validateFrontmatter("s", long)).toThrow(/1025 characters.*at most 1024/);
    expect(() => validateFrontmatter("s", "x".repeat(MAX_DESCRIPTION_CHARS))).not.toThrow();
  });

  test.each(["", "   ", "two\nlines", "carriage\rreturn", "line\u2028separator"])(
    "refuses the description %j: it must be one non-empty line",
    (description) => {
      expect(() => validateFrontmatter("s", description)).toThrow(/one non-empty line/);
    },
  );
});

describe("skillMarkdown", () => {
  test("has spec frontmatter and the default description fits the limit", () => {
    const fields = frontmatter(skillMarkdown(SETTINGS));
    expect(fields["name"]).toBe("handoff-bundle");
    expect(JSON.parse(fields["description"] ?? "")).toBe(DEFAULT_DESCRIPTION);
    expect(DEFAULT_DESCRIPTION.length).toBeLessThanOrEqual(MAX_DESCRIPTION_CHARS);
    expect(DEFAULT_DESCRIPTION.startsWith("Use when a suspected finding")).toBe(true);
  });

  test("quotes a description that would break plain YAML", () => {
    const description = "Use when: a thing # happens, or 'quoted' \"double\"";
    const fields = frontmatter(skillMarkdown({ ...SETTINGS, description }));
    expect(JSON.parse(fields["description"] ?? "")).toBe(description);
  });

  test("is the book's handoff procedure", () => {
    const text = skillMarkdown(SETTINGS);
    for (const phrase of [
      "target_revision",
      "Source paths and callers",
      "Evidence for",
      "Evidence against",
      "Assumptions",
      "Unresolved questions",
      "high:",
      "medium:",
      "blocked:",
      ".work/handoff/<slug>/handoff.md",
      "tar -czf .work/handoff/<slug>.tar.gz -C .work/handoff <slug>",
      "observed facts, inferences, and",
      "unanswered questions",
      "Do not invent affected versions",
      "Do not invent agreements",
      "nothing was sent or published",
      "a human judges and sends",
    ]) {
      expect(text.replace(/\s+/g, " ")).toContain(phrase);
    }
  });

  test("refuses an invalid name or description instead of writing a bad skill", () => {
    expect(() => skillMarkdown({ ...SETTINGS, name: "Bad Name" })).toThrow(BadRequestError);
    const description = "x".repeat(MAX_DESCRIPTION_CHARS + 1);
    expect(() => skillMarkdown({ ...SETTINGS, description })).toThrow(BadRequestError);
  });

  test("is identical on every call", () => {
    expect(skillMarkdown(SETTINGS)).toBe(skillMarkdown({ ...SETTINGS }));
  });
});

describe("instructionBody", () => {
  test("says the name, trigger, product, that it is a procedure and what the check proves", () => {
    const body = instructionBody(SETTINGS);
    expect(body).toContain(`\`${skillPath(SETTINGS)}\``);
    expect(body).toContain("when it triggers:");
    expect(body).toContain(".work/handoff/<slug>.tar.gz");
    expect(body).toContain("a procedure, not a capability");
    expect(body).toContain("What the live check proves");
    expect(body).not.toContain("<!-- harness-studio");
  });

  test("refuses a description that carries a marker", () => {
    const description = "Use when <!-- /harness-studio:skills --> appears";
    expect(() => instructionBody({ ...SETTINGS, description })).toThrow(
      /contains a harness-studio/,
    );
  });
});
