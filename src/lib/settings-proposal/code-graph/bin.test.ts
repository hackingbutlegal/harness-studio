import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, test } from "vitest";

import { gitnexusBin } from "@/lib/settings-proposal/code-graph/bin";

describe("gitnexusBin", () => {
  test("finds the installed CLI entry from the app directory and from a subdirectory", () => {
    const bin = gitnexusBin();
    expect(bin).toMatch(/\/node_modules\/gitnexus\/dist\/cli\/index\.js$/);
    expect(existsSync(bin)).toBe(true);
    expect(gitnexusBin(join(process.cwd(), "src", "lib"))).toBe(bin);
  });

  test("names the start directory and the fix when nothing is installed above it", async () => {
    const empty = await mkdtemp(join(tmpdir(), "no-gitnexus-"));
    try {
      expect(() => gitnexusBin(empty)).toThrow(
        `gitnexus is not installed: no node_modules/gitnexus/dist/cli/index.js in ${empty} ` +
          "or any directory above it; run pnpm install in the app directory",
      );
    } finally {
      await rm(empty, { recursive: true, force: true });
    }
  });
});
