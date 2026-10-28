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

/** A matched file's bytes and the byte offset where each of its lines starts. */
type SourceBytes = { bytes: Buffer; lineStarts: number[] };

function indexLines(bytes: Buffer): SourceBytes {
  const lineStarts = [0];
  for (let at = bytes.indexOf(NEWLINE); at !== -1; at = bytes.indexOf(NEWLINE, at + 1)) {
    lineStarts.push(at + 1);
  }
  return { bytes, lineStarts };
}

/** The 0-based index of the line holding `offset`: the last line start at or before it. */
function lineIndex(lineStarts: readonly number[], offset: number): number {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if ((lineStarts[mid] ?? 0) <= offset) low = mid;
    else high = mid - 1;
  }
  return low;
}

async function readBytes(
  ctx: EvalCtx,
  path: string,
  hashes: ReadonlyMap<string, string>,
): Promise<SourceBytes | string> {
  let content: string | null;
  try {
    content = await ctx.readTarget(path);
  } catch (error) {
    return `cannot read ${path}: ${error instanceof Error ? error.message : String(error)}`;
  }
  if (content === null) return `${path} no longer exists`;
  const expected = hashes.get(path);
  if (expected !== undefined && sha256(content) !== expected) {
    return `${path} changed after the scan`;
  }
  return indexLines(Buffer.from(content, "utf8"));
}

/**
 * Whether the 1-based column Semgrep reported agrees with the offset, counting the line's
 * prefix in bytes or in characters (the schema does not say which). An offset counted from
 * after a byte order mark lands 3 bytes early and fails this on every line after the first.
 */
function columnFits(prefix: Buffer, col: number): boolean {
  return col === prefix.length + 1 || col === [...prefix.toString("utf8")].length + 1;
}

function expressionAt(source: SourceBytes, result: SemgrepResult): string | null {
  const { bytes, lineStarts } = source;
  const { startOffset, endOffset, startLine, startCol } = result;
  if (startOffset >= endOffset || endOffset > bytes.length) return null;
  const line = lineIndex(lineStarts, startOffset);
  if (line + 1 !== startLine) return null;
  const lineStart = lineStarts[line] ?? 0;
  if (!columnFits(bytes.subarray(lineStart, startOffset), startCol)) return null;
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
 *   ctx: The evaluation context; files are read through its repo-confined `readTarget`.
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
  const files = new Map<string, SourceBytes>();
  const inventory: Inventory = { matches: [], positions: [] };
  for (const result of [...results].sort(byPosition)) {
    let source = files.get(result.path);
    if (source === undefined) {
      const read = await readBytes(ctx, result.path, hashes);
      if (typeof read === "string") return { ok: false, problem: read };
      source = read;
      files.set(result.path, source);
    }
    const expression = expressionAt(source, result);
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
