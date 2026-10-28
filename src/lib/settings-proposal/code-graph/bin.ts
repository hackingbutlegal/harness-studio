/**
 * Where the app's own pinned `gitnexus` lives. Every spawn is
 * `run(process.execPath, [gitnexusBin(), ...args])`: the installed package's CLI entry run
 * by this Node, never a `gitnexus` found on `PATH`.
 *
 * The path is found on disk, not through `require.resolve`: the production build (Turbopack)
 * rewrites `createRequire(import.meta.url).resolve("gitnexus/package.json")` into a module
 * id, which an end-to-end run against `next start` showed as a number instead of a path.
 */
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

const CLI_REL = join("node_modules", "gitnexus", "dist", "cli", "index.js");

/**
 * Resolves the CLI entry of the installed `gitnexus` package by walking up from `start`
 * (the app's working directory, where `next start` and the tests run) until a
 * `node_modules/gitnexus/dist/cli/index.js` exists.
 *
 * Throws:
 *   Error naming `start` when the package is not installed anywhere above it.
 */
export function gitnexusBin(start: string = process.cwd()): string {
  let dir = start;
  for (;;) {
    const candidate = join(dir, CLI_REL);
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error(
    `gitnexus is not installed: no ${CLI_REL} in ${start} or any directory above it; ` +
      "run pnpm install in the app directory",
  );
}
