import { describe, expect, test } from "vitest";

import { cleanGap, shortGap } from "@/ui/gap-text";

describe("cleanGap", () => {
  test("strips colour and cursor escape sequences", () => {
    expect(cleanGap("\u001b[36mvite\u001b[0m v8 \u001b[2K\u001b[1Gbuilding")).toBe(
      "vite v8 building",
    );
  });

  test("leaves plain text alone", () => {
    expect(cleanGap("GitHub answered HTTP 404")).toBe("GitHub answered HTTP 404");
  });
});

describe("shortGap", () => {
  test("keeps a short first line", () => {
    expect(shortGap("GitHub answered HTTP 404, not a success status\nmore")).toBe(
      "GitHub answered HTTP 404, not a success status",
    );
  });

  test("cuts a long line at a word boundary with an ellipsis", () => {
    const long = `${"word ".repeat(50)}end`;
    const short = shortGap(long);
    expect(short.length).toBeLessThanOrEqual(161);
    expect(short.endsWith("…")).toBe(true);
    expect(short).not.toMatch(/ …$/);
  });

  test("returns an empty string for empty text", () => {
    expect(shortGap("")).toBe("");
  });
});
