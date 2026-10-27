import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, test } from "vitest";

import {
  parseSemgrepJson,
  scanArgs,
  type ParseOutcome,
} from "@/lib/components/deterministic-tools/semgrep";

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), "__fixtures__", "scan-output.json");

function parsed(outcome: ParseOutcome) {
  if (!outcome.ok) throw new Error(`expected a parse, got: ${outcome.problem}`);
  return outcome.output;
}

describe("parseSemgrepJson", () => {
  test("reads results, errors and scanned paths from Semgrep's JSON shape", () => {
    const output = parsed(parseSemgrepJson(readFileSync(FIXTURE, "utf8")));
    expect(output.version).toBe("1.140.0");
    expect(output.results).toEqual([
      {
        path: "src/Core/Jobs/Runner.cs",
        checkId: "process-and-raw-sql",
        startLine: 9,
        startCol: 13,
        startOffset: 187,
        endOffset: 216,
      },
      {
        path: "src/Infrastructure/Repositories/UserRepository.cs",
        checkId: "process-and-raw-sql",
        startLine: 1,
        startCol: 1,
        startOffset: 0,
        endOffset: 29,
      },
    ]);
    expect(output.scanned).toEqual([
      "src/Api/Broken.cs",
      "src/Core/Jobs/Runner.cs",
      "src/Infrastructure/Repositories/UserRepository.cs",
    ]);
  });

  test("summarizes each error with its level, type, path and message", () => {
    const { errors } = parsed(parseSemgrepJson(readFileSync(FIXTURE, "utf8")));
    expect(errors).toEqual([
      "warn PartialParsing in src/Api/Broken.cs: Syntax error at line src/Api/Broken.cs:4:\n" +
        " `}` was unexpected",
      "error Timeout: Timeout when running process-and-raw-sql on src/Api/Huge.cs",
    ]);
  });

  test("never takes the login-gated extra.lines placeholder as the matched code", () => {
    const text = readFileSync(FIXTURE, "utf8");
    expect(text).toContain("requires login");
    expect(JSON.stringify(parsed(parseSemgrepJson(text)))).not.toContain("requires login");
  });

  test("refuses output that is not JSON or lacks the fields the check relies on", () => {
    const problem = (stdout: string) => {
      const outcome = parseSemgrepJson(stdout);
      return outcome.ok ? null : outcome.problem;
    };
    expect(problem("")).toMatch(/not a JSON object/);
    expect(problem("[]")).toMatch(/not a JSON object/);
    expect(problem('{"results": [], "errors": []}')).toMatch(/paths\.scanned/);
    expect(problem('{"results": [], "errors": [], "paths": {"scanned": [1]}}')).toMatch(
      /paths\.scanned/,
    );
    const noCheckId = { results: [{ path: "a.cs" }], errors: [], paths: { scanned: [] } };
    expect(problem(JSON.stringify(noCheckId))).toMatch(/result 1 lacks/);
    const badOffset = {
      results: [{ path: "a.cs", check_id: "r", start: { line: 1, col: 1, offset: -1 }, end: {} }],
      errors: [],
      paths: { scanned: [] },
    };
    expect(problem(JSON.stringify(badOffset))).toMatch(/or offsets/);
    const noCol = { ...badOffset, results: [{ ...badOffset.results[0], start: { line: 1 } }] };
    expect(problem(JSON.stringify(noCol))).toMatch(/start line and col/);
  });
});

describe("scanArgs", () => {
  test("pins metrics off, rule ids as declared, and nosemgrep comments disabled", () => {
    expect(scanArgs(".semgrep/r.yml", ["src", "lib"])).toEqual([
      "scan",
      "--config",
      ".semgrep/r.yml",
      "--json",
      "--metrics=off",
      "--disable-version-check",
      "--no-rewrite-rule-ids",
      "--disable-nosem",
      "src",
      "lib",
    ]);
  });
});
