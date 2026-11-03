import { describe, expect, test } from "vitest";

import { changeKind, diffCounts, manifestTotals, totalsSentence } from "@/ui/plan-stats";

const NEW_DIFF = "--- /dev/null\n+++ b/a.md\n@@ -0,0 +1,2 @@\n+one\n+two\n";
const EDIT_DIFF = "--- a/b.sh\n+++ b/b.sh\n@@ -1,3 +1,3 @@\n keep\n-old\n+new\n+more\n";

describe("diffCounts", () => {
  test("counts added and removed lines, not the file headers", () => {
    expect(diffCounts(NEW_DIFF)).toEqual({ added: 2, removed: 0 });
    expect(diffCounts(EDIT_DIFF)).toEqual({ added: 2, removed: 1 });
  });

  test("an empty diff counts nothing", () => {
    expect(diffCounts("")).toEqual({ added: 0, removed: 0 });
  });
});

describe("changeKind", () => {
  const changes = [
    { path: "a.md", before: null, after: "x" },
    { path: "b.sh", before: "old", after: "new" },
  ];

  test("is new without content before, else changed", () => {
    expect(changeKind(changes, "a.md")).toBe("new");
    expect(changeKind(changes, "b.sh")).toBe("changed");
    expect(changeKind(changes, "unknown")).toBe("changed");
  });
});

describe("manifestTotals and totalsSentence", () => {
  const changes = [
    { path: "a.md", before: null, after: "x" },
    { path: "b.sh", before: "old", after: "new" },
  ];
  const diffs = { "a.md": NEW_DIFF, "b.sh": EDIT_DIFF };

  test("sums files, kinds and lines over the diffs", () => {
    expect(manifestTotals(changes, diffs)).toEqual({
      files: 2,
      created: 1,
      changed: 1,
      added: 4,
      removed: 1,
    });
  });

  test("reads as one sentence, with components when grouped", () => {
    const totals = manifestTotals(changes, diffs);
    expect(totalsSentence(totals)).toBe("2 files: 1 new, 1 changed, +4 −1.");
    expect(totalsSentence(totals, 3)).toBe("2 files across 3 components: 1 new, 1 changed, +4 −1.");
  });

  test("leaves out a kind with no files and keeps the singular", () => {
    const only = manifestTotals(changes, { "a.md": NEW_DIFF });
    expect(totalsSentence(only, 1)).toBe("1 file across 1 component: 1 new, +2 −0.");
  });
});
