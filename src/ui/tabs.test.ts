import { describe, expect, test } from "vitest";

import { tabAfterKey } from "@/ui/tabs";

describe("tabAfterKey", () => {
  test("arrows move to the neighbour and wrap at both ends", () => {
    expect(tabAfterKey("Learn", "ArrowRight")).toBe("Generate");
    expect(tabAfterKey("Evidence", "ArrowRight")).toBe("Learn");
    expect(tabAfterKey("Generate", "ArrowLeft")).toBe("Learn");
    expect(tabAfterKey("Learn", "ArrowLeft")).toBe("Evidence");
  });

  test("Home and End jump to the first and last tab", () => {
    expect(tabAfterKey("Evaluate", "Home")).toBe("Learn");
    expect(tabAfterKey("Learn", "End")).toBe("Evidence");
  });

  test("other keys move nowhere", () => {
    expect(tabAfterKey("Learn", "Enter")).toBeNull();
    expect(tabAfterKey("Learn", "a")).toBeNull();
  });
});
