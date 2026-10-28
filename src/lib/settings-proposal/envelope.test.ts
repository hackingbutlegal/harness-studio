import { describe, expect, test } from "vitest";

import {
  extractJsonBlock,
  isEnvelope,
  parseEnvelope,
  unwrapEnvelope,
} from "@/lib/settings-proposal/envelope";

const NOTES = { observed: ["package.json: scripts.test = vitest run"], assumptions: [] };

describe("isEnvelope", () => {
  test("needs a settings key and no key outside the envelope", () => {
    expect(isEnvelope({ settings: {}, ...NOTES })).toBe(true);
    expect(isEnvelope({ settings: [] })).toBe(true);
    expect(isEnvelope({ settings: {}, extra: 1 })).toBe(false);
    expect(isEnvelope({ commands: [] })).toBe(false);
    expect(isEnvelope([{ kind: "reach" }])).toBe(false);
    expect(isEnvelope(null)).toBe(false);
  });
});

describe("parseEnvelope", () => {
  test("defaults the lists and drops non-string items", () => {
    const parsed = parseEnvelope({ settings: { a: 1 }, observed: ["x", 2, null] });
    expect(parsed).toEqual({
      ok: true,
      envelope: { settings: { a: 1 }, observed: ["x"], assumptions: [], open_questions: [] },
    });
  });

  test("refuses a non-object and a missing settings key", () => {
    expect(parseEnvelope("text")).toEqual({ ok: false, reason: "the answer is not a JSON object" });
    expect(parseEnvelope({ observed: [] })).toEqual({
      ok: false,
      reason: 'the answer has no "settings" key',
    });
  });
});

describe("unwrapEnvelope", () => {
  test("passes bare settings through without notes", () => {
    expect(unwrapEnvelope({ commands: [] })).toEqual({ settings: { commands: [] }, notes: null });
    expect(unwrapEnvelope([1])).toEqual({ settings: [1], notes: null });
  });

  test("splits an envelope into settings and notes", () => {
    expect(unwrapEnvelope({ settings: { a: 1 }, ...NOTES, open_questions: ["q"] })).toEqual({
      settings: { a: 1 },
      notes: { observed: NOTES.observed, assumptions: [], open_questions: ["q"] },
    });
  });
});

describe("extractJsonBlock", () => {
  test("reads a fenced block, bare JSON, or the first-to-last brace span", () => {
    expect(extractJsonBlock('Here:\n```json\n{"settings": {"a": 1}}\n```\nDone.')).toEqual({
      settings: { a: 1 },
    });
    expect(extractJsonBlock(' {"a": 2} ')).toEqual({ a: 2 });
    expect(extractJsonBlock('I think {"a": 3} is right')).toEqual({ a: 3 });
  });

  test("returns undefined when nothing parses", () => {
    expect(extractJsonBlock("no json here")).toBeUndefined();
    expect(extractJsonBlock("{broken")).toBeUndefined();
    expect(extractJsonBlock("")).toBeUndefined();
  });
});
