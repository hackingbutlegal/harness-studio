import { describe, expect, test } from "vitest";

import { applyPlan, planChanges, sha256 } from "@/lib/generation/apply";
import { buildDiff } from "@/lib/generation/diff";

function memoryFs(initial: Record<string, string>) {
  const files = new Map(Object.entries(initial));
  const writes: string[] = [];
  return {
    files,
    writes,
    readFile: async (p: string) => files.get(p) ?? null,
    writeFile: async (p: string, s: string) => {
      writes.push(p);
      files.set(p, s);
    },
  };
}

describe("buildDiff", () => {
  test("shows a new file as created from /dev/null", () => {
    const diff = buildDiff({ path: "CLAUDE.md", before: null, after: "hello\n" });
    expect(diff).toContain("--- /dev/null");
    expect(diff).toContain("+++ b/CLAUDE.md");
    expect(diff).toContain("+hello");
  });

  test("shows removed and added lines for a modified file", () => {
    const diff = buildDiff({ path: "f.md", before: "keep\nold\n", after: "keep\nnew\n" });
    expect(diff).toContain("--- a/f.md");
    expect(diff).toContain("+++ b/f.md");
    expect(diff).toContain("-old");
    expect(diff).toContain("+new");
    expect(diff).toContain(" keep");
  });
});

describe("planChanges", () => {
  test("records the hash of the base content, treating a missing file as empty", () => {
    const plan = planChanges([
      { path: "a", before: "old", after: "new" },
      { path: "b", before: null, after: "created" },
    ]);
    expect(plan.baseHashes).toEqual({ a: sha256("old"), b: sha256("") });
  });

  test("gives the same id for the same changes", () => {
    const changes = [{ path: "a", before: "old", after: "new" }];
    expect(planChanges(changes).id).toBe(planChanges(structuredClone(changes)).id);
  });

  test("gives the same id regardless of change order", () => {
    const a = { path: "a", before: "1", after: "2" };
    const b = { path: "b", before: null, after: "3" };
    expect(planChanges([a, b]).id).toBe(planChanges([b, a]).id);
  });

  test("gives a different id when any change differs", () => {
    const base = planChanges([{ path: "a", before: "old", after: "new" }]).id;
    expect(planChanges([{ path: "a", before: "old", after: "newer" }]).id).not.toBe(base);
    expect(planChanges([{ path: "b", before: "old", after: "new" }]).id).not.toBe(base);
    expect(planChanges([{ path: "a", before: null, after: "new" }]).id).not.toBe(base);
    expect(planChanges([{ path: "a", before: "", after: "new" }]).id).not.toBe(base);
  });

  test("throws on duplicate paths", () => {
    expect(() =>
      planChanges([
        { path: "a", before: null, after: "1" },
        { path: "a", before: null, after: "2" },
      ]),
    ).toThrow(/duplicate path "a"/);
  });
});

describe("sha256", () => {
  test("returns the hex digest", () => {
    expect(sha256("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  });
});

describe("applyPlan", () => {
  test("applyPlan refuses when a base file changed since planning (TOCTOU)", async () => {
    const plan = planChanges([{ path: "f", before: "old", after: "new" }]);
    const res = await applyPlan(
      plan,
      async () => "CHANGED",
      async () => {},
    );
    expect(res).toMatchObject({ refused: "f" });
  });

  test("applyPlan is a no-op write when content is unchanged", async () => {
    const plan = planChanges([{ path: "f", before: "same", after: "same" }]);
    const writes: string[] = [];
    await applyPlan(
      plan,
      async () => "same",
      async (p) => {
        writes.push(p);
      },
    );
    expect(writes).toEqual([]);
  });

  test("writes a changed file and reports it as applied", async () => {
    const fs = memoryFs({ f: "old" });
    const plan = planChanges([{ path: "f", before: "old", after: "new" }]);
    expect(await applyPlan(plan, fs.readFile, fs.writeFile)).toEqual({ applied: ["f"] });
    expect(fs.files.get("f")).toBe("new");
  });

  test("creates a file that was absent at planning time", async () => {
    const fs = memoryFs({});
    const plan = planChanges([{ path: "new.md", before: null, after: "hi" }]);
    expect(await applyPlan(plan, fs.readFile, fs.writeFile)).toEqual({ applied: ["new.md"] });
    expect(fs.files.get("new.md")).toBe("hi");
  });

  test("refuses to create a file that appeared since planning", async () => {
    const fs = memoryFs({ "new.md": "someone else" });
    const plan = planChanges([{ path: "new.md", before: null, after: "hi" }]);
    expect(await applyPlan(plan, fs.readFile, fs.writeFile)).toMatchObject({
      refused: "new.md",
    });
    expect(fs.writes).toEqual([]);
  });

  test("checks every base hash before writing anything", async () => {
    const fs = memoryFs({ first: "old1", second: "CHANGED" });
    const plan = planChanges([
      { path: "first", before: "old1", after: "new1" },
      { path: "second", before: "old2", after: "new2" },
    ]);
    const res = await applyPlan(plan, fs.readFile, fs.writeFile);
    expect(res).toMatchObject({ refused: "second" });
    expect(fs.writes).toEqual([]);
    expect(fs.files.get("first")).toBe("old1");
  });

  test("writes only the files whose content changes", async () => {
    const fs = memoryFs({ same: "x", diff: "y" });
    const plan = planChanges([
      { path: "same", before: "x", after: "x" },
      { path: "diff", before: "y", after: "z" },
    ]);
    expect(await applyPlan(plan, fs.readFile, fs.writeFile)).toEqual({ applied: ["diff"] });
    expect(fs.writes).toEqual(["diff"]);
  });

  test("refuses a plan with no base hash for a change", async () => {
    const fs = memoryFs({ f: "old" });
    const plan = { ...planChanges([{ path: "f", before: "old", after: "new" }]), baseHashes: {} };
    const res = await applyPlan(plan, fs.readFile, fs.writeFile);
    expect(res).toEqual({ refused: "f", reason: expect.stringMatching(/no base hash/) });
    expect(fs.writes).toEqual([]);
  });

  test("propagates a write failure", async () => {
    const plan = planChanges([{ path: "f", before: "old", after: "new" }]);
    const failingWrite = async () => {
      throw new Error("disk full");
    };
    await expect(applyPlan(plan, async () => "old", failingWrite)).rejects.toThrow("disk full");
  });
});

describe("applyPlan plan integrity", () => {
  test("refuses a missing base hash for a path named like an Object member", async () => {
    const fs = memoryFs({ constructor: "old" });
    const changes = [{ path: "constructor", before: "old", after: "new" }];
    const plan = { ...planChanges(changes), baseHashes: {} };
    const res = await applyPlan(plan, fs.readFile, fs.writeFile);
    expect(res).toEqual({ refused: "constructor", reason: expect.stringMatching(/no base hash/) });
    expect(fs.writes).toEqual([]);
  });

  test("plans and applies a change to a path named __proto__", async () => {
    const fs = memoryFs({});
    fs.files.set("__proto__", "old");
    const plan = planChanges([{ path: "__proto__", before: "old", after: "new" }]);
    expect(Object.hasOwn(plan.baseHashes, "__proto__")).toBe(true);
    expect(await applyPlan(plan, fs.readFile, fs.writeFile)).toEqual({ applied: ["__proto__"] });
    expect(fs.files.get("__proto__")).toBe("new");
  });

  test("refuses a plan whose changes no longer match its id", async () => {
    const fs = memoryFs({ f: "old" });
    const plan = planChanges([{ path: "f", before: "old", after: "new" }]);
    const tampered = { ...plan, changes: [{ path: "f", before: "old", after: "EVIL" }] };
    const res = await applyPlan(tampered, fs.readFile, fs.writeFile);
    expect(res).toEqual({ refused: plan.id, reason: expect.stringMatching(/plan id mismatch/) });
    expect(fs.writes).toEqual([]);
  });

  test("refuses a plan with duplicate paths", async () => {
    const fs = memoryFs({ f: "old" });
    const plan = {
      id: "forged",
      changes: [
        { path: "f", before: "old", after: "1" },
        { path: "f", before: "old", after: "2" },
      ],
      baseHashes: { f: sha256("old") },
    };
    const res = await applyPlan(plan, fs.readFile, fs.writeFile);
    expect(res).toEqual({ refused: "forged", reason: expect.stringMatching(/duplicate path "f"/) });
    expect(fs.writes).toEqual([]);
  });
});
