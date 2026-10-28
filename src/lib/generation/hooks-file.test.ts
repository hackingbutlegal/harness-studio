import { describe, expect, it } from "vitest";

import {
  hasHook,
  hooksProblem,
  mergeHooks,
  parseSettings,
  renderSettings,
  type WantedHook,
} from "@/lib/generation/hooks-file";

const POST_LOG: WantedHook = {
  event: "PostToolUse",
  matcher: "Bash",
  command: "bash scripts/hooks/log.sh",
};
const SESSION: WantedHook = {
  event: "SessionStart",
  command: "bash scripts/hooks/start.sh",
  timeout: 5,
};

describe("parseSettings", () => {
  it("treats no file and empty text as an empty object", () => {
    expect(parseSettings(null)).toEqual({});
    expect(parseSettings("  \n")).toEqual({});
  });

  it("parses an object", () => {
    expect(parseSettings('{"permissions":{"allow":[]}}')).toEqual({ permissions: { allow: [] } });
  });

  it.each([
    ["{not json", "not valid JSON"],
    ["[1]", "must hold a JSON object"],
    ["null", "must hold a JSON object"],
    ['"text"', "must hold a JSON object"],
  ])("refuses %j", (text, message) => {
    expect(() => parseSettings(text)).toThrow(message);
  });
});

describe("hooksProblem", () => {
  it("accepts settings without hooks or with valid hooks", () => {
    expect(hooksProblem({})).toBeNull();
    expect(hooksProblem(mergeHooks({}, [POST_LOG]))).toBeNull();
  });

  it("names the failing field", () => {
    const problem = hooksProblem({
      hooks: { PostToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "" }] }] },
    });
    expect(problem).toContain("hooks.PostToolUse[0].hooks[0].command");
  });

  it("refuses unknown events, extra keys and a non-object hooks value", () => {
    expect(hooksProblem({ hooks: { OnLunch: [] } })).not.toBeNull();
    expect(
      hooksProblem({ hooks: { Stop: [{ hooks: [{ type: "command", command: "x", extra: 1 }] }] } }),
    ).toContain("hooks.Stop[0].hooks[0]");
    expect(hooksProblem({ hooks: "bash x.sh" })).toContain("hooks");
  });
});

describe("mergeHooks", () => {
  it("adds wanted hooks and preserves other keys", () => {
    const merged = mergeHooks({ permissions: { allow: ["Bash(ls:*)"] } }, [POST_LOG, SESSION]);
    expect(merged).toEqual({
      permissions: { allow: ["Bash(ls:*)"] },
      hooks: {
        PostToolUse: [
          { matcher: "Bash", hooks: [{ type: "command", command: "bash scripts/hooks/log.sh" }] },
        ],
        SessionStart: [
          { hooks: [{ type: "command", command: "bash scripts/hooks/start.sh", timeout: 5 }] },
        ],
      },
    });
  });

  it("is idempotent: merging again yields an equal object and the same rendering", () => {
    const once = mergeHooks({}, [POST_LOG, SESSION]);
    const twice = mergeHooks(once, [POST_LOG, SESSION]);
    expect(twice).toEqual(once);
    expect(renderSettings(twice)).toBe(renderSettings(once));
  });

  it("does not mutate its input", () => {
    const input = mergeHooks({}, [POST_LOG]);
    const snapshot = structuredClone(input);
    mergeHooks(input, [{ ...POST_LOG, command: "bash scripts/hooks/other.sh" }]);
    expect(input).toEqual(snapshot);
  });

  it("identifies a hook by event, matcher and command", () => {
    const base = mergeHooks({}, [POST_LOG]);
    const sameMatcher = mergeHooks(base, [{ ...POST_LOG, command: "bash scripts/hooks/b.sh" }]);
    expect(sameMatcher["hooks"]).toEqual({
      PostToolUse: [
        {
          matcher: "Bash",
          hooks: [
            { type: "command", command: "bash scripts/hooks/log.sh" },
            { type: "command", command: "bash scripts/hooks/b.sh" },
          ],
        },
      ],
    });
    const otherMatcher = mergeHooks(base, [{ ...POST_LOG, matcher: "Edit" }]);
    expect((otherMatcher["hooks"] as { PostToolUse: unknown[] }).PostToolUse).toHaveLength(2);
  });

  it("refuses to merge into malformed existing hooks", () => {
    expect(() => mergeHooks({ hooks: { PreToolUse: [{ hooks: [] }] } }, [POST_LOG])).toThrow(
      "existing hooks are malformed, refusing to merge",
    );
  });
});

describe("hasHook", () => {
  it("finds a merged hook and only that identity", () => {
    const settings = mergeHooks({}, [POST_LOG]);
    expect(hasHook(settings, POST_LOG)).toBe(true);
    expect(hasHook(settings, { ...POST_LOG, matcher: "Edit" })).toBe(false);
    expect(hasHook(settings, { event: POST_LOG.event, command: POST_LOG.command })).toBe(false);
    expect(hasHook(settings, { ...POST_LOG, event: "PreToolUse" })).toBe(false);
    expect(hasHook(settings, { ...POST_LOG, command: "bash other.sh" })).toBe(false);
  });

  it("is false for malformed settings rather than throwing", () => {
    expect(hasHook({ hooks: 42 }, POST_LOG)).toBe(false);
  });
});

describe("renderSettings", () => {
  it("writes two-space JSON with a final newline", () => {
    expect(renderSettings({ a: 1 })).toBe('{\n  "a": 1\n}\n');
  });
});
