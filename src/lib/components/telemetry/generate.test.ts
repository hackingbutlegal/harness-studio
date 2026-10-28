import { describe, expect, test } from "vitest";

import { BadRequestError } from "@/lib/api/errors";
import { telemetry } from "@/lib/components/telemetry";
import { EXAMPLE_CONFIG, telemetryConfigSchema } from "@/lib/components/telemetry/config";
import {
  build,
  cfgFor,
  genCtx,
  newRepo,
  put,
  SETTINGS,
  slurp,
  studioOf,
} from "@/lib/components/telemetry/test-world";

const HOOKS = ".claude/settings.json";

function hooksOf(text: string | null): Record<string, { matcher?: string; hooks: unknown[] }[]> {
  return JSON.parse(text ?? "{}").hooks;
}

describe("plan", () => {
  test("refuses a config without a telemetry entry and shows an example", async () => {
    const repo = await newRepo();
    const error = await telemetry.plan(genCtx(repo, cfgFor(repo, undefined))).catch((e) => e);
    expect(error).toBeInstanceOf(BadRequestError);
    expect(String(error.message)).toContain('components["telemetry"]');
    expect(String(error.message)).toContain("retention");
  });

  test("the example config passes its own schema", () => {
    expect(telemetryConfigSchema.safeParse(EXAMPLE_CONFIG).success).toBe(true);
  });

  test("writes the block, both scripts, the schema and one hook per default event", async () => {
    const repo = await newRepo();
    const cfg = cfgFor(repo, SETTINGS);
    const plan = await telemetry.plan(genCtx(repo, cfg));
    expect(plan.changes.map((c) => c.path).sort()).toEqual([
      ".claude/settings.json",
      ".work/telemetry/schema.md",
      "CLAUDE.md",
      "scripts/decision.sh",
      "scripts/hooks/ledger-append.sh",
    ]);
    await build(repo, cfg);
    const hooks = hooksOf(await slurp(studioOf(repo), HOOKS));
    expect(Object.keys(hooks)).toEqual([
      "SessionStart",
      "UserPromptSubmit",
      "PreToolUse",
      "PostToolUse",
      "Stop",
      "SessionEnd",
    ]);
    expect(hooks["PreToolUse"]).toEqual([
      { matcher: "", hooks: [{ type: "command", command: "bash scripts/hooks/ledger-append.sh" }] },
    ]);
    expect(hooks["Stop"]).toEqual([
      { hooks: [{ type: "command", command: "bash scripts/hooks/ledger-append.sh" }] },
    ]);
  });

  test("custom events replace the default six", async () => {
    const repo = await newRepo();
    const cfg = cfgFor(repo, { ...SETTINGS, events: ["PostToolUse", "PostToolUseFailure"] });
    await build(repo, cfg);
    const hooks = hooksOf(await slurp(studioOf(repo), HOOKS));
    expect(Object.keys(hooks)).toEqual(["PostToolUse", "PostToolUseFailure"]);
    expect(hooks["PostToolUseFailure"]?.[0]?.matcher).toBe("");
    expect(await slurp(studioOf(repo), "CLAUDE.md")).toContain(
      "PostToolUse, PostToolUseFailure (set in",
    );
  });
});

describe("plan: hooks file", () => {
  test("merges into existing settings without touching other keys or hooks", async () => {
    const existing = {
      permissions: { allow: ["Bash(ls:*)"] },
      hooks: {
        PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "bash guard.sh" }] }],
      },
    };
    const repo = await newRepo();
    await put(studioOf(repo), { [HOOKS]: JSON.stringify(existing) });
    await build(repo, cfgFor(repo, SETTINGS));
    const merged = JSON.parse((await slurp(studioOf(repo), HOOKS)) ?? "{}");
    expect(merged.permissions).toEqual(existing.permissions);
    expect(merged.hooks.PreToolUse).toHaveLength(2);
    expect(merged.hooks.PreToolUse[0]).toEqual(existing.hooks.PreToolUse[0]);
  });

  test("planning an applied repo again changes nothing", async () => {
    const repo = await newRepo();
    const cfg = cfgFor(repo, SETTINGS);
    await build(repo, cfg);
    const again = await telemetry.plan(genCtx(repo, cfg));
    for (const change of again.changes) expect(change.after).toBe(change.before);
  });

  test("leaves an existing file's formatting alone when every hook is present", async () => {
    const repo = await newRepo();
    const cfg = cfgFor(repo, SETTINGS);
    await build(repo, cfg);
    const spaced = JSON.stringify(
      JSON.parse((await slurp(studioOf(repo), HOOKS)) ?? "{}"),
      null,
      4,
    );
    await put(studioOf(repo), { [HOOKS]: spaced });
    const again = await telemetry.plan(genCtx(repo, cfg));
    expect(again.changes.find((c) => c.path === HOOKS)?.after).toBe(spaced);
  });

  test("names a malformed hooks file and does not plan over it", async () => {
    const repo = await newRepo();
    await put(studioOf(repo), { [HOOKS]: '{"hooks": {"PreToolUse": "nope"}}' });
    const error = await telemetry.plan(genCtx(repo, cfgFor(repo, SETTINGS))).catch((e) => e);
    expect(error).toBeInstanceOf(BadRequestError);
    expect(String(error.message)).toContain(".claude/settings.json");
    expect(String(error.message)).toContain("malformed");
    expect(await slurp(studioOf(repo), HOOKS)).toBe('{"hooks": {"PreToolUse": "nope"}}');
  });

  test("names a hooks file that is not JSON", async () => {
    const repo = await newRepo();
    await put(studioOf(repo), { [HOOKS]: "{not json" });
    const error = await telemetry.plan(genCtx(repo, cfgFor(repo, SETTINGS))).catch((e) => e);
    expect(error).toBeInstanceOf(BadRequestError);
    expect(String(error.message)).toContain("not valid JSON");
  });

  test("the instruction block states what, where, who, context, decisions and redaction", async () => {
    const repo = await newRepo();
    await build(repo, cfgFor(repo, SETTINGS));
    const claude = (await slurp(studioOf(repo), "CLAUDE.md")) ?? "";
    expect(claude).toContain("<!-- harness-studio:telemetry -->");
    for (const phrase of [
      ".work/telemetry/ledger.jsonl",
      "your account of your work",
      "Do not read the ledger into your context",
      'bash scripts/decision.sh "<what you chose>" "<why>"',
      "treat the ledger as sensitive regardless",
      "2 configured",
    ]) {
      expect(claude).toContain(phrase);
    }
  });

  test("the schema file holds the six retention answers and the reasoning-summary rule", async () => {
    const repo = await newRepo();
    await build(repo, cfgFor(repo, SETTINGS));
    const schema = (await slurp(studioOf(repo), ".work/telemetry/schema.md")) ?? "";
    expect(schema).toContain("## Retention decisions");
    expect(schema).toContain(
      `6. When, if ever, should it be revised? ${SETTINGS.retention.revised}`,
    );
    expect(schema).toContain(`1. What is worth preserving? ${SETTINGS.retention.keep}`);
    expect(schema).toContain("recorded only when a stream provides one");
  });
});

describe("config", () => {
  test("rejects an invalid pattern and one that matches the empty string", () => {
    const base = { retention: SETTINGS.retention };
    const invalid = telemetryConfigSchema.safeParse({ ...base, redactPatterns: ["("] });
    const empty = telemetryConfigSchema.safeParse({ ...base, redactPatterns: ["x*"] });
    expect(invalid.success).toBe(false);
    expect(empty.success).toBe(false);
  });
});

describe("missing", () => {
  test("lists every part of an empty repo, with the hooks file", async () => {
    const repo = await newRepo();
    const missing = await telemetry.missing(genCtx(repo, cfgFor(repo, SETTINGS)));
    expect(missing).toEqual([
      "CLAUDE.md (no telemetry marker block)",
      "scripts/hooks/ledger-append.sh",
      "scripts/decision.sh",
      ".work/telemetry/schema.md",
      ".claude/settings.json",
    ]);
  });

  test("is empty once built", async () => {
    const repo = await newRepo();
    const cfg = cfgFor(repo, SETTINGS);
    await build(repo, cfg);
    expect(await telemetry.missing(genCtx(repo, cfg))).toEqual([]);
  });

  test("names the hooks file and the absent event when one hook is missing", async () => {
    const repo = await newRepo();
    const cfg = cfgFor(repo, SETTINGS);
    await build(repo, cfg);
    const hooks = JSON.parse((await slurp(studioOf(repo), HOOKS)) ?? "{}");
    delete hooks.hooks.PostToolUse;
    await put(studioOf(repo), { [HOOKS]: JSON.stringify(hooks) });
    const missing = await telemetry.missing(genCtx(repo, cfg));
    expect(missing).toEqual([
      ".claude/settings.json (no bash scripts/hooks/ledger-append.sh hook for PostToolUse)",
    ]);
  });

  test("names a malformed hooks file instead of throwing", async () => {
    const repo = await newRepo();
    const cfg = cfgFor(repo, SETTINGS);
    await build(repo, cfg);
    await put(studioOf(repo), { [HOOKS]: '{"hooks": []}' });
    const [problem] = (await telemetry.missing(genCtx(repo, cfg))).slice(-1);
    expect(problem).toContain(".claude/settings.json (existing hooks are malformed");
  });

  test("names a malformed marker block", async () => {
    const repo = await newRepo();
    const cfg = cfgFor(repo, SETTINGS);
    await build(repo, cfg);
    await put(studioOf(repo), { "CLAUDE.md": "<!-- harness-studio:telemetry -->\nno close\n" });
    const missing = await telemetry.missing(genCtx(repo, cfg));
    expect(missing[0]).toContain("CLAUDE.md (");
    expect(missing[0]).toContain("fix the markers by hand");
  });

  test("without a config entry it checks the default events", async () => {
    const repo = await newRepo();
    const missing = await telemetry.missing(genCtx(repo, cfgFor(repo, undefined)));
    expect(missing).toContain(".claude/settings.json");
  });
});

describe("component", () => {
  test("declares its place in the graph and an example", () => {
    expect(telemetry.name).toBe("telemetry");
    expect(telemetry.title).toBe("Telemetry");
    expect(telemetry.dependsOn).toEqual(["hooks"]);
    expect(telemetry.evidenceFile).toBe(".work/evidence/telemetry.md");
    expect(telemetry.proposeSettings(cfgFor("/x", undefined)).settings).toEqual(EXAMPLE_CONFIG);
    expect(telemetry.decisions().length).toBeGreaterThanOrEqual(6);
    expect(telemetry.describe()).toContain("masked");
  });
});
