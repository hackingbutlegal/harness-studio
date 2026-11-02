import { describe, expect, test } from "vitest";

import {
  LISTING_ENTRY_CHARS,
  MAX_DESCRIPTION_CHARS,
  SKILL_NAME,
  SKILL_NAME_PATTERN,
} from "@/lib/components/skills/config";
import {
  DESCRIPTION,
  instructionBody,
  SKILL_PATH,
  skillMarkdown,
} from "@/lib/components/skills/skill";

function frontmatter(markdown: string): Record<string, string> {
  const [, block] = markdown.split("---\n");
  const fields: Record<string, string> = {};
  for (const line of (block ?? "").trim().split("\n")) {
    const colon = line.indexOf(": ");
    fields[line.slice(0, colon)] = line.slice(colon + 2);
  }
  return fields;
}

describe("the fixed skill meets the Agent Skills spec and Claude Code's listing budget", () => {
  test("the name is 1 to 64 lowercase letters, digits or hyphens", () => {
    expect(SKILL_NAME).toMatch(SKILL_NAME_PATTERN);
    expect(SKILL_PATH).toBe(`.claude/skills/${SKILL_NAME}/SKILL.md`);
  });

  test("the pattern refuses what the spec refuses", () => {
    for (const bad of [
      "Handoff",
      "-lead",
      "trail-",
      "has space",
      "under_score",
      "",
      "a".repeat(65),
    ]) {
      expect(bad).not.toMatch(SKILL_NAME_PATTERN);
    }
    expect("a").toMatch(SKILL_NAME_PATTERN);
    expect("a".repeat(64)).toMatch(SKILL_NAME_PATTERN);
  });

  test("the description is one line, under both limits, with the use case first", () => {
    expect(DESCRIPTION).not.toMatch(/[\r\n\v\f\u0085\u2028\u2029]/);
    expect(DESCRIPTION.length).toBeLessThanOrEqual(MAX_DESCRIPTION_CHARS);
    expect(DESCRIPTION.length).toBeLessThanOrEqual(LISTING_ENTRY_CHARS);
    expect(DESCRIPTION.startsWith("Use when a suspected finding")).toBe(true);
  });

  test("neither the name nor the description can break the marker block", () => {
    expect(instructionBody()).not.toContain("<!-- harness-studio");
  });
});

describe("skillMarkdown", () => {
  test("has spec frontmatter with the description as a JSON string", () => {
    const fields = frontmatter(skillMarkdown());
    expect(fields["name"]).toBe(SKILL_NAME);
    expect(JSON.parse(fields["description"] ?? "")).toBe(DESCRIPTION);
  });

  test("is the book's handoff procedure", () => {
    const text = skillMarkdown();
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

  test("is identical on every call", () => {
    expect(skillMarkdown()).toBe(skillMarkdown());
  });
});

describe("instructionBody", () => {
  test("says the name, trigger, product, that it is a procedure and what the check proves", () => {
    const body = instructionBody();
    expect(body).toContain(`\`${SKILL_PATH}\``);
    expect(body).toContain(`\`${SKILL_NAME}\``);
    expect(body).toContain(`when it triggers: ${DESCRIPTION}`);
    expect(body).toContain(".work/handoff/<slug>.tar.gz");
    expect(body).toContain("a procedure, not a capability");
    expect(body).toContain("What the live check proves");
  });
});
