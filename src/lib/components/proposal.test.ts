import { describe, expect, test } from "vitest";

import { EXAMPLE_CONFIG } from "@/lib/components/hooks/config";
import { allDefault, leafPointers } from "@/lib/components/proposal";

describe("leafPointers", () => {
  test("lists JSON pointers of leaves", () => {
    expect(leafPointers({ a: 1, b: [{ c: "x" }] })).toEqual(["/a", "/b/0/c"]);
  });

  test("escapes slashes and tildes in keys", () => {
    expect(leafPointers({ "a/b": 1, "c~d": 2 })).toEqual(["/a~1b", "/c~0d"]);
  });
});

describe("allDefault", () => {
  test("tags every leaf as default and keeps the settings", () => {
    const proposal = allDefault(EXAMPLE_CONFIG);
    expect(proposal.settings).toEqual(EXAMPLE_CONFIG);
    expect(Object.keys(proposal.sources)).toEqual(leafPointers(EXAMPLE_CONFIG));
    expect(new Set(Object.values(proposal.sources))).toEqual(new Set(["default"]));
  });

  test("a component with no settings has no sources", () => {
    expect(allDefault(undefined)).toEqual({ settings: undefined, sources: {} });
  });
});
