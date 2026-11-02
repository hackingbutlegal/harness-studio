import { describe, expect, test } from "vitest";

import { BadRequestError } from "@/lib/api/errors";
import { hooks } from "@/lib/components/hooks";
import { hooksConfigSchema, type HooksConfig } from "@/lib/components/hooks/config";
import {
  cfgFor,
  genCtx,
  makeRepo,
  readRepoFile,
  writeRepoFile,
} from "@/lib/components/hooks/test-world";

const CONTROL: HooksConfig = { job: "control" };
const ENRICH: HooksConfig = { job: "enrich", contextFile: "threads/index.md" };
const OBSERVE: HooksConfig = { job: "observe" };
const HANDOFF: HooksConfig = { job: "handoff" };

function changeAt(changes: { path: string; after: string }[], path: string): string {
  const change = changes.find((c) => c.path === path);
  if (change === undefined) throw new Error(`no change planned for ${path}`);
  return change.after;
}

describe("hooks component", () => {
  test("declares its name, title, dependencies and evidence file", () => {
    expect(hooks.name).toBe("hooks");
    expect(hooks.title).toBe("Hooks");
    expect(hooks.dependsOn).toEqual([]);
    expect(hooks.evidenceFile).toBe(".work/evidence/hooks.md");
  });

  test("plan without a config entry throws a BadRequestError showing an example", async () => {
    const plan = hooks.plan(genCtx(cfgFor("/nowhere", undefined)));
    await expect(plan).rejects.toThrow(BadRequestError);
    await expect(plan).rejects.toThrow(/components\["hooks"\].*"job":"control"/);
  });

  test("describe, decisions and the example config are usable", () => {
    expect(hooks.describe()).toContain("Control");
    expect(hooks.decisions().length).toBeGreaterThan(0);
    const example = hooks.proposeSettings(cfgFor("/nowhere", undefined)).settings;
    expect(hooksConfigSchema.safeParse(example).success).toBe(true);
  });
});

describe.each([
  ["control", CONTROL, "PreToolUse", "Bash", "scripts/hooks/control.sh"],
  ["enrich", ENRICH, "SessionStart", undefined, "scripts/hooks/enrich.sh"],
  ["observe", OBSERVE, "PostToolUse", undefined, "scripts/hooks/observe.sh"],
  ["handoff", HANDOFF, "Stop", undefined, "scripts/hooks/handoff.sh"],
] as const)("%s plan", (job, entry, event, matcher, script) => {
  test("proposes the instruction block, the script and the hooks file", async () => {
    const cfg = await makeRepo(entry, {}, false);
    const plan = await hooks.plan(genCtx(cfg));
    expect(plan.changes.map((c) => c.path)).toEqual(["CLAUDE.md", script, ".claude/settings.json"]);
    const instruction = changeAt(plan.changes, "CLAUDE.md");
    expect(instruction).toContain("<!-- harness-studio:hooks -->");
    expect(instruction).toContain(`Job: ${job}.`);
    expect(instruction).toContain("Instructions describe behavior; the hook enforces or records");
    const settings = JSON.parse(changeAt(plan.changes, ".claude/settings.json")) as {
      hooks: Record<string, { matcher?: string; hooks: { type: string; command: string }[] }[]>;
    };
    expect(settings.hooks[event]).toEqual([
      {
        ...(matcher === undefined ? {} : { matcher }),
        hooks: [{ type: "command", command: `bash ${script}` }],
      },
    ]);
  });

  test("applying the plan makes missing empty and re-planning an empty diff", async () => {
    const cfg = await makeRepo(entry, {}, false);
    expect((await hooks.missing(genCtx(cfg))).length).toBe(3);
    const first = await hooks.plan(genCtx(cfg));
    for (const change of first.changes)
      await writeRepoFile(cfg.studioPath, change.path, change.after);
    expect(await hooks.missing(genCtx(cfg))).toEqual([]);
    const second = await hooks.plan(genCtx(cfg));
    for (const change of second.changes) expect(change.after).toBe(change.before);
  });
});

describe("hooks file merge", () => {
  const existing = JSON.stringify(
    {
      permissions: { allow: ["Bash(ls:*)"] },
      hooks: {
        PreToolUse: [
          { matcher: "Bash", hooks: [{ type: "command", command: "bash other.sh" }] },
          { matcher: "Write", hooks: [{ type: "command", command: "bash writes.sh" }] },
        ],
        Stop: [{ hooks: [{ type: "command", command: "bash stop.sh" }] }],
      },
    },
    null,
    4,
  );

  test("adds the hook beside other hooks and keeps every other key", async () => {
    const cfg = await makeRepo(CONTROL, { ".claude/settings.json": existing }, false);
    const plan = await hooks.plan(genCtx(cfg));
    const merged = JSON.parse(changeAt(plan.changes, ".claude/settings.json")) as {
      permissions: unknown;
      hooks: Record<string, { matcher?: string; hooks: { command: string }[] }[]>;
    };
    expect(merged.permissions).toEqual({ allow: ["Bash(ls:*)"] });
    expect(merged.hooks["Stop"]).toHaveLength(1);
    expect(merged.hooks["PreToolUse"]?.[0]?.hooks.map((h) => h.command)).toEqual([
      "bash other.sh",
      "bash scripts/hooks/control.sh",
    ]);
    expect(merged.hooks["PreToolUse"]?.[1]?.matcher).toBe("Write");
  });

  test("leaves a file that already holds the hook byte for byte unchanged", async () => {
    const cfg = await makeRepo(CONTROL, { ".claude/settings.json": existing }, false);
    const first = await hooks.plan(genCtx(cfg));
    await writeRepoFile(
      cfg.studioPath,
      ".claude/settings.json",
      changeAt(first.changes, ".claude/settings.json"),
    );
    const hand = (await readRepoFile(cfg.studioPath, ".claude/settings.json")) ?? "";
    const reindented = JSON.stringify(JSON.parse(hand), null, 4);
    await writeRepoFile(cfg.studioPath, ".claude/settings.json", reindented);
    const second = await hooks.plan(genCtx(cfg));
    const change = second.changes.find((c) => c.path === ".claude/settings.json");
    expect(change?.after).toBe(reindented);
  });

  test("a malformed hooks file is named by missing and refused by plan, never overwritten", async () => {
    const cfg = await makeRepo(CONTROL, { ".claude/settings.json": "{ not json" }, false);
    const parts = await hooks.missing(genCtx(cfg));
    expect(
      parts.some((p) =>
        p.startsWith(".claude/settings.json (not usable: settings file is not valid JSON"),
      ),
    ).toBe(true);
    await expect(hooks.plan(genCtx(cfg))).rejects.toThrow(/\.claude\/settings\.json is not usable/);
    expect(await readRepoFile(cfg.studioPath, ".claude/settings.json")).toBe("{ not json");
  });

  test("a hooks key of the wrong shape is reported as invalid", async () => {
    const bad = JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: "command" }] }] } });
    const cfg = await makeRepo(CONTROL, { ".claude/settings.json": bad }, false);
    const parts = await hooks.missing(genCtx(cfg));
    expect(parts.join("\n")).toContain("invalid hooks key");
    await expect(hooks.plan(genCtx(cfg))).rejects.toThrow(BadRequestError);
  });
});

describe("hooks missing", () => {
  test("names the absent config alone", async () => {
    expect(await hooks.missing(genCtx(cfgFor("/nowhere", undefined)))).toEqual([
      'components["hooks"] in the target config (not set; add it on the Generate tab)',
    ]);
  });

  test("names the marker, the script and the hook that are absent", async () => {
    const cfg = await makeRepo(CONTROL, {}, false);
    expect(await hooks.missing(genCtx(cfg))).toEqual([
      "CLAUDE.md (no hooks marker block)",
      "scripts/hooks/control.sh",
      ".claude/settings.json (no PreToolUse hook running `bash scripts/hooks/control.sh`)",
    ]);
  });

  test("a malformed marker block is named with the reason", async () => {
    const cfg = await makeRepo(
      CONTROL,
      { "CLAUDE.md": "<!-- harness-studio:hooks -->\nx\n" },
      false,
    );
    const [first] = await hooks.missing(genCtx(cfg));
    expect(first).toContain("CLAUDE.md (");
    expect(first).toContain("fix the markers by hand");
  });
});

describe("instruction block", () => {
  test("control lists the patterns as data, the event, matcher and probe", async () => {
    const entry: HooksConfig = {
      job: "control",
      denyPatterns: [String.raw`rm\s+-rf "\$HOME"`],
      probeCommand: 'rm -rf "$HOME"',
    };
    const cfg = await makeRepo(entry, {}, false);
    const instruction = changeAt((await hooks.plan(genCtx(cfg))).changes, "CLAUDE.md");
    expect(instruction).toContain("`PreToolUse`, matcher: `Bash`");
    expect(instruction).toContain(String.raw`"rm\\s+-rf \"\\$HOME\""`);
    expect(instruction).toContain('asks Claude to run `rm -rf "$HOME"`');
  });

  test("a pattern holding a marker is refused with the target named", async () => {
    const entry: HooksConfig = { job: "control", denyPatterns: ["<!-- harness-studio:x -->"] };
    const cfg = await makeRepo(entry, {}, false);
    await expect(hooks.plan(genCtx(cfg))).rejects.toThrow(/target "demo".*marker/);
  });
});
