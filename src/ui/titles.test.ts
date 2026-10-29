import { describe, expect, test } from "vitest";

import { titlesFor } from "@/ui/titles";

const COMPONENTS = [
  { name: "hooks", title: "Hooks" },
  { name: "local-validation", title: "Local Validation" },
];

describe("titlesFor", () => {
  test("maps names to titles in the given order", () => {
    expect(titlesFor(COMPONENTS, ["local-validation", "hooks"])).toEqual([
      "Local Validation",
      "Hooks",
    ]);
  });

  test("keeps a name that has no title", () => {
    expect(titlesFor(COMPONENTS, ["telemetry"])).toEqual(["telemetry"]);
  });

  test("returns nothing for no names", () => {
    expect(titlesFor(COMPONENTS, [])).toEqual([]);
  });
});
