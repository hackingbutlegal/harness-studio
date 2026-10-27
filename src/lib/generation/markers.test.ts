import { describe, expect, test } from "vitest";

import { upsertMarkerBlock } from "@/lib/generation/markers";

const OPEN = "<!-- harness-studio:local-validation -->";
const CLOSE = "<!-- /harness-studio:local-validation -->";

describe("upsertMarkerBlock", () => {
  test("upsertMarkerBlock is idempotent for the same body", () => {
    const once = upsertMarkerBlock("# Doc\n", "local-validation", "X");
    expect(upsertMarkerBlock(once, "local-validation", "X")).toBe(once);
  });

  test("upsertMarkerBlock replaces the block in place, not appending", () => {
    const once = upsertMarkerBlock("# Doc\n", "local-validation", "A");
    const twice = upsertMarkerBlock(once, "local-validation", "B");
    expect(twice).toContain("B");
    expect(twice).not.toContain("A");
    expect(twice.match(/<!-- harness-studio:local-validation -->/g)?.length).toBe(1);
  });

  test("appends after a blank line when content ends with a newline", () => {
    expect(upsertMarkerBlock("# Doc\n", "local-validation", "X")).toBe(
      `# Doc\n\n${OPEN}\nX\n${CLOSE}\n`,
    );
  });

  test("adds the missing newline before appending to content without one", () => {
    expect(upsertMarkerBlock("# Doc", "local-validation", "X")).toBe(
      `# Doc\n\n${OPEN}\nX\n${CLOSE}\n`,
    );
  });

  test("writes only the block into empty content", () => {
    expect(upsertMarkerBlock("", "local-validation", "X")).toBe(`${OPEN}\nX\n${CLOSE}\n`);
  });

  test("keeps content around the block untouched when replacing", () => {
    const content = `# Top\n\n${OPEN}\nold\n${CLOSE}\n\n# Bottom\n`;
    expect(upsertMarkerBlock(content, "local-validation", "new")).toBe(
      `# Top\n\n${OPEN}\nnew\n${CLOSE}\n\n# Bottom\n`,
    );
  });

  test("does not treat a component with a longer name as the same block", () => {
    const other = upsertMarkerBlock("", "local-validation-2", "OTHER");
    const result = upsertMarkerBlock(other, "local-validation", "MINE");
    expect(result).toContain("OTHER");
    expect(result).toContain("MINE");
    expect(upsertMarkerBlock(result, "local-validation", "MINE")).toBe(result);
  });

  test("escapes regex metacharacters in the component name", () => {
    const axb = upsertMarkerBlock("", "axb", "AXB");
    const result = upsertMarkerBlock(axb, "a.b", "DOT");
    expect(result).toContain("AXB");
    expect(result).toContain("<!-- harness-studio:a.b -->\nDOT\n");
    expect(upsertMarkerBlock(result, "a.b", "DOT2")).toContain("AXB");
  });

  test("throws naming the component when the close marker is missing", () => {
    expect(() => upsertMarkerBlock(`# Doc\n${OPEN}\nX\n`, "local-validation", "Y")).toThrow(
      /local-validation/,
    );
  });

  test("throws naming the component when the close marker precedes the open marker", () => {
    expect(() => upsertMarkerBlock(`${CLOSE}\nX\n${OPEN}\n`, "local-validation", "Y")).toThrow(
      /local-validation/,
    );
  });

  test("throws naming the component when the block appears twice", () => {
    const block = `${OPEN}\nX\n${CLOSE}\n`;
    expect(() => upsertMarkerBlock(`${block}${block}`, "local-validation", "Y")).toThrow(
      /local-validation/,
    );
  });

  test("rejects a body containing this component's close marker on the first call", () => {
    expect(() => upsertMarkerBlock("# Doc\n", "local-validation", `X\n${CLOSE}\nY`)).toThrow(
      /local-validation.*marker/,
    );
  });

  test("rejects a body containing another component's open marker", () => {
    const body = "see <!-- harness-studio:other -->";
    expect(() => upsertMarkerBlock("", "local-validation", body)).toThrow(/local-validation/);
  });

  test("throws when only a close marker is present", () => {
    expect(() => upsertMarkerBlock(`# Doc\n${CLOSE}\n`, "local-validation", "Y")).toThrow(
      /local-validation/,
    );
  });
});
