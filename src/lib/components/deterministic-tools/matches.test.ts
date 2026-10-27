import { describe, expect, test } from "vitest";

import {
  buildInventory,
  type InventoryOutcome,
} from "@/lib/components/deterministic-tools/matches";
import type { SemgrepResult } from "@/lib/components/deterministic-tools/semgrep";
import { evalCtx, makeWorld } from "@/lib/components/deterministic-tools/test-world";
import { sha256 } from "@/lib/generation/apply";

const BOM = "\uFEFF";
const FILE = "src/A.cs";
const CONTENT = [
  `${BOM}class A {`,
  "  // ünïcode",
  '  void M() { Process.Start("x"); Process.Start("x"); }',
  '  string N() => "é" + Process.Start("y");',
  "}",
  "",
].join("\n");

/** The result Semgrep would report, with its column counted in characters or in bytes. */
function resultAt(
  expression: string,
  nth: number,
  opts: { shift?: number; bytes?: boolean } = {},
): SemgrepResult {
  let index = -1;
  for (let i = 0; i <= nth; i += 1) index = CONTENT.indexOf(expression, index + 1);
  const before = CONTENT.slice(0, index);
  const linePrefix = before.slice(before.lastIndexOf("\n") + 1);
  const startOffset = Buffer.byteLength(before) + (opts.shift ?? 0);
  return {
    path: FILE,
    checkId: "rule",
    startLine: before.split("\n").length,
    startCol: (opts.bytes === true ? Buffer.byteLength(linePrefix) : linePrefix.length) + 1,
    startOffset,
    endOffset: startOffset + Buffer.byteLength(expression),
  };
}

async function inventoryOf(
  results: SemgrepResult[],
  files: Record<string, string> = { [FILE]: CONTENT },
  hashes: Map<string, string> = new Map([[FILE, sha256(CONTENT)]]),
): Promise<InventoryOutcome> {
  const world = await makeWorld();
  world.files = files;
  return buildInventory(evalCtx(world), results, hashes);
}

describe("buildInventory", () => {
  test("slices complete expressions by byte offset, keeps duplicates, sorts by position", async () => {
    const outcome = await inventoryOf([
      resultAt('Process.Start("x")', 1),
      resultAt('Process.Start("x")', 0),
    ]);
    expect(outcome).toEqual({
      ok: true,
      inventory: {
        matches: [
          { path: FILE, api: "rule", expression: 'Process.Start("x")' },
          { path: FILE, api: "rule", expression: 'Process.Start("x")' },
        ],
        positions: [
          { path: FILE, line: 3 },
          { path: FILE, line: 3 },
        ],
      },
    });
  });

  test("accepts a column counted in characters or in bytes after non-ASCII text", async () => {
    for (const bytes of [false, true]) {
      const outcome = await inventoryOf([resultAt('Process.Start("y")', 0, { bytes })]);
      expect(outcome).toMatchObject({ ok: true });
      if (outcome.ok) expect(outcome.inventory.matches[0]?.expression).toBe('Process.Start("y")');
    }
  });

  test("refuses offsets counted from after the byte order mark instead of guessing", async () => {
    const shifted = resultAt('Process.Start("x")', 0, { shift: -3 });
    const outcome = await inventoryOf([shifted]);
    expect(outcome).toEqual({
      ok: false,
      problem:
        `semgrep reported ${FILE}:3 at bytes ${shifted.startOffset}-${shifted.endOffset}, ` +
        "which does not fit the file's content",
    });
  });

  test("refuses a file that changed after the scan or no longer exists", async () => {
    const changed = await inventoryOf([resultAt('Process.Start("x")', 0)], {
      [FILE]: `${CONTENT}// edited\n`,
    });
    expect(changed).toEqual({ ok: false, problem: `${FILE} changed after the scan` });
    const gone = await inventoryOf([resultAt('Process.Start("x")', 0)], {});
    expect(gone).toEqual({ ok: false, problem: `${FILE} no longer exists` });
  });

  test("places matches on the first byte and on a last line without a newline", async () => {
    const content = "a();\n\nb();";
    const at = (startLine: number, startOffset: number): SemgrepResult => ({
      path: FILE,
      checkId: "rule",
      startLine,
      startCol: 1,
      startOffset,
      endOffset: startOffset + 3,
    });
    const files = { [FILE]: content };
    const outcome = await inventoryOf([at(1, 0), at(3, 6)], files, new Map());
    expect(outcome.ok && outcome.inventory.positions.map((p) => p.line)).toEqual([1, 3]);
    expect(await inventoryOf([at(2, 6)], files, new Map())).toMatchObject({ ok: false });
  });

  test("finds the line of many matches in a large file without rescanning it each time", async () => {
    const line = 'Process.Start("x");\n';
    const count = 20_000;
    const content = line.repeat(count);
    const results: SemgrepResult[] = Array.from({ length: count }, (_, i) => ({
      path: FILE,
      checkId: "rule",
      startLine: i + 1,
      startCol: 1,
      startOffset: i * line.length,
      endOffset: i * line.length + line.length - 2,
    }));
    const world = await makeWorld();
    world.files = { [FILE]: content };
    const started = performance.now();
    const outcome = await buildInventory(evalCtx(world), results, new Map());
    const elapsedMs = performance.now() - started;
    expect(outcome.ok && outcome.inventory.positions.at(-1)).toEqual({ path: FILE, line: count });
    expect(elapsedMs).toBeLessThan(1_000);
  });

  test("an empty result list is an empty inventory", async () => {
    expect(await inventoryOf([])).toEqual({ ok: true, inventory: { matches: [], positions: [] } });
  });
});
