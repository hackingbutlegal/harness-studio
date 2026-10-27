import type { SemgrepResult } from "@/lib/components/deterministic-tools/semgrep";
import type { EvalCtx } from "@/lib/components/types";
import { sha256 } from "@/lib/generation/apply";

/** One inventory entry, keyed on (path, API, complete matched expression). */
export type Match = { path: string; api: string; expression: string };

/** Where a match starts, stored apart from the key so a moved line keeps the match equal. */
export type Position = { path: string; line: number };

export type Inventory = { matches: Match[]; positions: Position[] };

export type InventoryOutcome = { ok: true; inventory: Inventory } | { ok: false; problem: string };

const NEWLINE = 0x0a;

function byPosition(a: SemgrepResult, b: SemgrepResult): number {
  if (a.path !== b.path) return a.path < b.path ? -1 : 1;
  return a.startOffset - b.startOffset || a.endOffset - b.endOffset;
}

function lineAt(bytes: Buffer, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset; i += 1) {
    if (bytes[i] === NEWLINE) line += 1;
  }
  return line;
}

async function readBytes(
  ctx: EvalCtx,
  path: string,
  hashes: ReadonlyMap<string, string>,
): Promise<Buffer | string> {
  let content: string | null;
  try {
    content = await ctx.readFile(path);
  } catch (error) {
    return `cannot read ${path}: ${error instanceof Error ? error.message : String(error)}`;
  }
  if (content === null) return `${path} no longer exists`;
  const expected = hashes.get(path);
  if (expected !== undefined && sha256(content) !== expected) {
    return `${path} changed after the scan`;
  }
  return Buffer.from(content, "utf8");
}

/**
 * Whether the 1-based column Semgrep reported agrees with the offset, counting the line's
 * prefix in bytes or in characters (the schema does not say which). An offset counted from
 * after a byte order mark lands 3 bytes early and fails this on every line after the first.
 */
function columnFits(bytes: Buffer, offset: number, col: number): boolean {
  const lineStart = offset === 0 ? 0 : bytes.lastIndexOf(NEWLINE, offset - 1) + 1;
  const prefix = bytes.subarray(lineStart, offset);
  return col === prefix.length + 1 || col === [...prefix.toString("utf8")].length + 1;
}

function expressionAt(bytes: Buffer, result: SemgrepResult): string | null {
  const { startOffset, endOffset, startLine, startCol } = result;
  if (startOffset >= endOffset || endOffset > bytes.length) return null;
  if (lineAt(bytes, startOffset) !== startLine) return null;
  if (!columnFits(bytes, startOffset, startCol)) return null;
  return bytes.subarray(startOffset, endOffset).toString("utf8");
}

/**
 * Builds the inventory from scan results, reading each matched expression from the file.
 *
 * Semgrep's own snippet field is gated behind login, so the complete matched expression is
 * the file's bytes between the reported start and end offsets, counted from the first byte
 * of the file. A span outside the file, or one whose start disagrees with the reported line
 * and column, is refused rather than guessed.
 *
 * Args:
 *   ctx: The evaluation context; files are read through its repo-confined `readFile`.
 *   results: Parsed scan results, in any order; duplicates are kept.
 *   hashes: Content hashes captured before the scan; a file that no longer matches is refused.
 *
 * Returns:
 *   Matches and positions in the same order (by path, then offset), or a problem.
 */
export async function buildInventory(
  ctx: EvalCtx,
  results: readonly SemgrepResult[],
  hashes: ReadonlyMap<string, string>,
): Promise<InventoryOutcome> {
  const files = new Map<string, Buffer>();
  const inventory: Inventory = { matches: [], positions: [] };
  for (const result of [...results].sort(byPosition)) {
    let bytes = files.get(result.path);
    if (bytes === undefined) {
      const read = await readBytes(ctx, result.path, hashes);
      if (typeof read === "string") return { ok: false, problem: read };
      bytes = read;
      files.set(result.path, bytes);
    }
    const expression = expressionAt(bytes, result);
    if (expression === null) {
      return {
        ok: false,
        problem:
          `semgrep reported ${result.path}:${result.startLine} at bytes ` +
          `${result.startOffset}-${result.endOffset}, which does not fit the file's content`,
      };
    }
    inventory.matches.push({ path: result.path, api: result.checkId, expression });
    inventory.positions.push({ path: result.path, line: result.startLine });
  }
  return { ok: true, inventory };
}
