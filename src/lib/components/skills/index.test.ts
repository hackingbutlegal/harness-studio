import { describe, expect, test } from "vitest";

import { BadRequestError } from "@/lib/api/errors";
import { skills } from "@/lib/components/skills";
import { cfgWith, genCtx, SETTINGS, SKILL_FILE } from "@/lib/components/skills/test-world";

describe("skills component", () => {
  test("is named, titled and independent", () => {
    expect(skills.name).toBe("skills");
    expect(skills.title).toBe("Skills");
    expect(skills.dependsOn).toEqual([]);
    expect(skills.evidenceFile).toBe(".work/evidence/skills.md");
    expect(skills.proposeSettings(cfgWith(SETTINGS)).settings).toEqual(SETTINGS);
    expect(skills.decisions().length).toBeGreaterThan(3);
    expect(skills.describe()).toContain("does not prove the procedure is followed");
  });
});

describe("skills.plan", () => {
  test("without a config entry it throws a BadRequestError showing an example", async () => {
    const plan = skills.plan(genCtx({}, cfgWith(undefined)));
    await expect(plan).rejects.toThrow(BadRequestError);
    await expect(plan).rejects.toThrow(/components\["skills"\].*shouldTrigger.*shouldNotTrigger/);
  });

  test("proposes the marker block and the skill, keeping the file's own content", async () => {
    const plan = await skills.plan(genCtx({ "CLAUDE.md": "# Mine\n" }));
    expect(plan.changes.map((c) => c.path)).toEqual(["CLAUDE.md", SKILL_FILE]);
    const [instruction, skill] = plan.changes;
    expect(instruction?.after.startsWith("# Mine\n")).toBe(true);
    expect(instruction?.after).toContain("<!-- harness-studio:skills -->");
    expect(instruction?.after).toContain("<!-- /harness-studio:skills -->");
    expect(skill?.before).toBeNull();
    expect(skill?.after.startsWith("---\nname: handoff-bundle\n")).toBe(true);
  });

  test("uses the configured name for the directory and frontmatter", async () => {
    const cfg = cfgWith({ ...SETTINGS, name: "report-finding" });
    const plan = await skills.plan(genCtx({}, cfg));
    const skill = plan.changes.find((c) => c.path === ".claude/skills/report-finding/SKILL.md");
    expect(skill?.after).toContain("name: report-finding\n");
  });

  test("re-planning on the applied files is a no-op with the same id each time", async () => {
    const files: Record<string, string> = { "CLAUDE.md": "# Mine\n" };
    const first = await skills.plan(genCtx(files));
    expect((await skills.plan(genCtx(files))).id).toBe(first.id);
    for (const change of first.changes) files[change.path] = change.after;
    const second = await skills.plan(genCtx(files));
    for (const change of second.changes) expect(change.before).toBe(change.after);
  });

  test("refuses a description over the spec limit even if the config skipped validation", async () => {
    const cfg = cfgWith({ ...SETTINGS, description: "x".repeat(1025) });
    await expect(skills.plan(genCtx({}, cfg))).rejects.toThrow(/at most 1024/);
  });
});

describe("skills.missing", () => {
  test("names the absent config first", async () => {
    expect(await skills.missing(genCtx({}, cfgWith(undefined)))).toEqual([
      'components["skills"] in the target config (not set; add it on the Generate tab)',
    ]);
  });

  test("lists the marker block and the skill file until the plan is applied", async () => {
    expect(await skills.missing(genCtx({ "CLAUDE.md": "# Mine\n" }))).toEqual([
      "CLAUDE.md (no skills marker block)",
      SKILL_FILE,
    ]);
    const files: Record<string, string> = { "CLAUDE.md": "# Mine\n" };
    for (const change of (await skills.plan(genCtx(files))).changes) {
      files[change.path] = change.after;
    }
    expect(await skills.missing(genCtx(files))).toEqual([]);
  });

  test("reports a malformed marker block instead of throwing", async () => {
    const files = { "CLAUDE.md": "<!-- harness-studio:skills -->\nno close\n", [SKILL_FILE]: "x" };
    const [part] = await skills.missing(genCtx(files));
    expect(part).toMatch(/^CLAUDE\.md \(.*; fix the markers by hand\)$/);
  });
});
