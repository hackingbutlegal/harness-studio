import { posix } from "node:path";

import { z } from "zod";

const ruleId = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,63}$/, "id must be lowercase letters, digits or -");

function hasControlOrBackslash(value: string): boolean {
  for (const char of value) {
    const code = char.charCodeAt(0);
    if (code < 0x20 || code === 0x7f || char === "\\") return true;
  }
  return false;
}

/**
 * Reports whether `path` is a clean repo-relative scan root: not absolute, already
 * normalized (no `./`, `//` or trailing `/`), no `..` segment, no leading `-` (Semgrep would
 * read it as an option), and no control characters or backslashes. `.` means the whole repo.
 */
export function isScanRoot(path: string): boolean {
  return (
    path !== "" &&
    !hasControlOrBackslash(path) &&
    !path.startsWith("/") &&
    !path.startsWith("-") &&
    !path.endsWith("/") &&
    posix.normalize(path) === path &&
    !path.split("/").includes("..")
  );
}

const scanRoot = z
  .string()
  .refine(
    isScanRoot,
    "paths must be repo-relative and normalized, for example src or src/Api: " +
      "no leading / or -, no .., no ./ or trailing /",
  );

/** App-owned settings for Deterministic Tools, stored under `components` in the config. */
export const deterministicToolsConfigSchema = z.object({
  /** The concrete question the scan answers, for example an inventory of one API. */
  question: z.string().min(1),
  rule: z.object({
    id: ruleId,
    languages: z.array(z.string().min(1)).min(1),
    /** Semgrep patterns, combined as `pattern-either`. */
    patterns: z.array(z.string().min(1)).min(1),
    message: z.string().min(1),
  }),
  /** Repo-relative scan roots, for example `["src"]`. */
  paths: z.array(scanRoot).min(1),
  /** Extensions every expected file has, for example `[".cs"]`; drives the coverage check. */
  extensions: z.array(z.string().regex(/^\.[A-Za-z0-9]+$/, "extension like .cs")).min(1),
  /** Code the rule must match, kept as a regression case. */
  shouldMatch: z.string().min(1),
  /** Code the rule must not match. */
  shouldNotMatch: z.string().min(1),
});

export type DeterministicToolsConfig = z.infer<typeof deterministicToolsConfigSchema>;

/** A complete example entry, shown when the config is missing. */
export const EXAMPLE_CONFIG: DeterministicToolsConfig = {
  question: "Where does src/ call Process.Start, FromSqlRaw or ExecuteSqlRaw?",
  rule: {
    id: "process-and-raw-sql",
    languages: ["csharp"],
    patterns: ["Process.Start(...)", "$CTX.FromSqlRaw(...)", "$CTX.ExecuteSqlRaw(...)"],
    message: "Process.Start or raw SQL call; it needs review and is not a finding",
  },
  paths: ["src"],
  extensions: [".cs"],
  shouldMatch: [
    "using System.Diagnostics;",
    'class Example { void Run() { Process.Start("ls"); } }',
  ].join("\n"),
  shouldNotMatch: 'class Example { void Run() { var name = "Process.Start"; } }',
};
