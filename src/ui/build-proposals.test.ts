import { describe, expect, test } from "vitest";

import type { BuildComponentView } from "@/lib/build/view";
import type { TargetConfig } from "@/lib/config/target-config";
import { needsSettings, withProposals } from "@/ui/build-proposals";

const config: TargetConfig = {
  id: "app",
  repoPath: "/work/app",
  studioPath: "/work/app_studio",
  usage: "run-from-studio",
  label: "app",
  task: "find bugs",
  agentInstructionFile: "CLAUDE.md",
  hooksFile: ".claude/settings.local.json",
  orchestration: { adapter: "no-runtime", handle: {} },
  readiness: [],
  commandAllowlist: [],
  containerEngine: "docker",
  components: { hooks: { job: "observe" } },
};

function row(component: string, saved: unknown, settings: unknown): BuildComponentView {
  return {
    recommendation: {
      component: component as BuildComponentView["recommendation"]["component"],
      title: component,
      gives: "",
      because: "",
      include: "yes",
      built: false,
    },
    decisions: [],
    schema: settings === undefined ? null : {},
    saved,
    proposal: { settings, sources: {} },
    agentProposal: null,
    missing: [],
  };
}

describe("needsSettings", () => {
  test("is true only for a component with a schema and nothing saved", () => {
    expect(needsSettings(row("memory", null, { threadsDir: "threads" }))).toBe(true);
    expect(needsSettings(row("hooks", { job: "observe" }, { job: "control" }))).toBe(false);
    expect(needsSettings(row("none", null, undefined))).toBe(false);
  });
});

describe("withProposals", () => {
  const rows = [
    row("local-validation", null, [{ kind: "tool", run: { command: "pnpm --version" } }]),
    row("hooks", { job: "observe" }, { job: "control" }),
    row("memory", null, { threadsDir: "threads" }),
    row("skills", null, { skills: [] }),
  ];

  test("applies proposals for chosen rows without saved settings, in row order", () => {
    const chosen = new Set(["local-validation", "hooks", "memory"]);
    const result = withProposals(config, rows, chosen);
    expect(result.applied).toEqual(["local-validation", "memory"]);
    expect(result.config["readiness"]).toEqual([
      { kind: "tool", run: { command: "pnpm --version" } },
    ]);
    expect(result.config["components"]).toEqual({
      hooks: { job: "observe" },
      memory: { threadsDir: "threads" },
    });
  });

  test("leaves the config untouched when nothing applies", () => {
    const result = withProposals(config, rows, new Set(["hooks"]));
    expect(result.applied).toEqual([]);
    expect(result.config).toBe(config);
  });
});
