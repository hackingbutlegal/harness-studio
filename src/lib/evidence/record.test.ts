import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  COMPONENT_STATES,
  renderEvidenceMarkdown,
  writeResult,
  type ResultRecord,
} from "@/lib/evidence/record";

let workDir: string;

beforeEach(async () => {
  workDir = await mkdtemp(join(tmpdir(), "hs-record-"));
});

afterEach(async () => {
  await rm(workDir, { recursive: true, force: true });
});

function record(overrides: Partial<ResultRecord> = {}): ResultRecord {
  return {
    component: "local-validation",
    state: "established",
    observed: ["a"],
    interpreted: ["b"],
    openQuestions: ["c"],
    limit: "d",
    evidencePaths: ["evidence/local-validation.md"],
    gap: null,
    ranAt: "2026-10-27T00:00:00.000Z",
    targetRevision: "abc123",
    ...overrides,
  };
}

describe("renderEvidenceMarkdown", () => {
  test("labels the three sections, the limit and the revision", () => {
    const md = renderEvidenceMarkdown(record());
    for (const s of ["Observed", "Interpreted", "Open questions", "Limit", "abc123"]) {
      expect(md).toContain(s);
    }
    expect(md).toContain("# local-validation");
    expect(md).toContain("target_revision: abc123");
  });

  test("renders (none) for empty lists", () => {
    const md = renderEvidenceMarkdown(record({ observed: [], interpreted: [], openQuestions: [] }));
    expect(md.match(/- \(none\)/g)).toHaveLength(3);
  });

  test("keeps a multi-line item on one bullet", () => {
    const md = renderEvidenceMarkdown(record({ observed: ["\n## Injected\n- fake"] }));
    expect(md).not.toMatch(/^## Injected/m);
    expect(md).not.toMatch(/^- fake/m);
  });
});

describe("renderEvidenceMarkdown line terminators", () => {
  test.each(["\r", "\u2028", "\u0085", "\n"])("neutralizes %j in items", (eol) => {
    const md = renderEvidenceMarkdown(record({ observed: [`x${eol}## Injected${eol}- fake`] }));
    expect(md.split(/\r\n|[\n\r\v\f\u0085\u2028\u2029]/)).not.toContain("## Injected");
    expect(md).not.toMatch(/^(## Injected|- fake)/m);
    expect(md).not.toMatch(/\r/);
  });

  test("a limit cannot add a section", () => {
    const md = renderEvidenceMarkdown(record({ limit: "x\n## Observed\n- fake" }));
    expect(md.match(/^## Observed/gm)).toHaveLength(1);
    expect(md).not.toMatch(/^- fake/m);
  });
});

describe("COMPONENT_STATES", () => {
  test("lists the five outcome states", () => {
    expect([...COMPONENT_STATES]).toEqual([
      "established",
      "blocked",
      "failed",
      "not-established",
      "not-needed",
    ]);
  });
});

describe("writeResult", () => {
  test("writes results/<component>.json that parses back to the record", async () => {
    const r = record();
    const path = await writeResult(workDir, r);
    expect(path).toBe(join(workDir, "results", "local-validation.json"));
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual(r);
  });

  test("rejects an unknown state and leaves no temp files", async () => {
    const bad = record({ state: "done" as ResultRecord["state"] });
    await expect(writeResult(workDir, bad)).rejects.toThrow(/state/);
    await writeResult(workDir, record());
    expect(await readdir(join(workDir, "results"))).toEqual(["local-validation.json"]);
  });

  test.each(["../x", "a/b", "", "-x", "A"])("rejects component %j", async (component) => {
    await expect(writeResult(workDir, record({ component }))).rejects.toThrow(/component/);
  });
});
