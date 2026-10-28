import { describe, expect, test } from "vitest";

import { BadRequestError } from "@/lib/api/errors";
import { EXAMPLE_CONFIG } from "@/lib/components/model-routing/config";
import { modelRouting } from "@/lib/components/model-routing";
import { POLICY_PATH } from "@/lib/components/model-routing/generate";
import { built, cfgWith, genCtx } from "@/lib/components/model-routing/test-world";

describe("model routing generation", () => {
  test("declares its contract", () => {
    expect(modelRouting.name).toBe("model-routing");
    expect(modelRouting.title).toBe("Model Routing");
    expect(modelRouting.dependsOn).toEqual(["telemetry"]);
    expect(modelRouting.evidenceFile).toBe(".work/evidence/model-routing.md");
  });

  test("plans the instruction file and the policy mirror", async () => {
    const plan = await modelRouting.plan(genCtx({ "CLAUDE.md": "# Demo\n" }));
    expect(plan.changes.map((c) => c.path)).toEqual(["CLAUDE.md", POLICY_PATH]);
  });

  test("the mirror carries the config, the app task types and no timestamp", async () => {
    const files = await built();
    const mirror = JSON.parse(files[POLICY_PATH] ?? "") as Record<string, unknown>;
    expect(Object.keys(mirror)).toEqual(["_note", "default", "tasks"]);
    expect(mirror["_note"]).toBe("mirror of the app-owned policy; the app enforces its own copy");
    expect(mirror["default"]).toEqual({ floor: "haiku", ceiling: "sonnet" });
    const tasks = mirror["tasks"] as { type: string; floor: string; ceiling: string }[];
    expect(tasks.map((t) => t.type)).toEqual([
      "harness-check",
      "file-search",
      "exploit-reasoning",
      "disclosure-draft",
      "baseline-survey",
      "settings-proposal",
    ]);
    expect(tasks.find((t) => t.type === "settings-proposal")).toMatchObject({
      floor: "sonnet",
      ceiling: "opus",
    });
    expect(tasks.find((t) => t.type === "baseline-survey")).toMatchObject({
      floor: "haiku",
      ceiling: "opus",
    });
    expect(files[POLICY_PATH]).not.toContain("generated_at");
  });

  test("a task type the config already names is not added twice", async () => {
    const cfg = cfgWith({
      ...EXAMPLE_CONFIG,
      tasks: [
        ...EXAMPLE_CONFIG.tasks,
        {
          type: "baseline-survey",
          description: "mine",
          patterns: ["survey"],
          floor: "sonnet",
          ceiling: "sonnet",
        },
      ],
    });
    const mirror = JSON.parse((await built(cfg))[POLICY_PATH] ?? "") as {
      tasks: { type: string }[];
    };
    expect(mirror.tasks.filter((t) => t.type === "baseline-survey")).toHaveLength(1);
  });

  test("the marker block tabulates bands and states the seam and the rules", async () => {
    const claude = (await built())["CLAUDE.md"] ?? "";
    expect(claude).toContain("<!-- harness-studio:model-routing -->");
    expect(claude).toContain("| `exploit-reasoning` | sonnet | opus | exploit, reachability");
    expect(claude).toContain("| any other task | haiku | sonnet |");
    expect(claude).toContain("enforced where the harness chooses a model");
    expect(claude).toContain("advisory");
    expect(claude).toContain("Start every task at its floor");
    expect(claude).toContain("scripts/decision.sh");
    expect(claude).toContain("Never go above the ceiling");
  });
});

describe("model routing generation: edges", () => {
  test("planning again changes nothing", async () => {
    const files = await built();
    const again = await modelRouting.plan(genCtx(files));
    for (const change of again.changes) expect(change.before).toBe(change.after);
  });

  test("pipes in a pattern cannot break the table", async () => {
    const [first, ...rest] = EXAMPLE_CONFIG.tasks;
    if (first === undefined) throw new Error("example has no tasks");
    const cfg = cfgWith({ ...EXAMPLE_CONFIG, tasks: [{ ...first, patterns: ["a|b"] }, ...rest] });
    expect((await built(cfg))["CLAUDE.md"]).toContain("a\\|b");
  });

  test("refuses a config value that contains a marker", async () => {
    const [first, ...rest] = EXAMPLE_CONFIG.tasks;
    if (first === undefined) throw new Error("example has no tasks");
    const patterns = ["<!-- harness-studio:x -->"];
    const cfg = cfgWith({ ...EXAMPLE_CONFIG, tasks: [{ ...first, patterns }, ...rest] });
    await expect(modelRouting.plan(genCtx({}, cfg))).rejects.toThrow(/marker/);
  });

  test("plan refuses a config without an entry, with an example", async () => {
    const run = modelRouting.plan(genCtx({}, cfgWith(undefined)));
    await expect(run).rejects.toBeInstanceOf(BadRequestError);
    await expect(run).rejects.toThrow(/components\["model-routing"\].*"default"/);
  });

  test("missing lists what is absent and is empty once built", async () => {
    const ctx = genCtx({ "CLAUDE.md": "# Demo\n" });
    expect(await modelRouting.missing(ctx)).toEqual([
      "CLAUDE.md (no model-routing marker block)",
      POLICY_PATH,
    ]);
    expect(await modelRouting.missing(genCtx(await built()))).toEqual([]);
  });

  test("missing names a malformed marker block", async () => {
    const files = { "CLAUDE.md": "<!-- harness-studio:model-routing -->\n", [POLICY_PATH]: "{}" };
    const [problem] = await modelRouting.missing(genCtx(files));
    expect(problem).toContain("fix the markers by hand");
  });

  test("guide gives decisions and a complete example", () => {
    expect(modelRouting.decisions().length).toBeGreaterThan(0);
    expect(modelRouting.proposeSettings(cfgWith(undefined)).settings).toEqual(EXAMPLE_CONFIG);
  });
});
