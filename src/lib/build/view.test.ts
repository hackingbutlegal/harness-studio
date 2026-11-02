import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { NotFoundError } from "@/lib/api/errors";
import { createProductionDeps, type HandlerDeps } from "@/lib/api/handlers";
import { buildOrder } from "@/lib/build/recommend";
import { buildView, factsSentence } from "@/lib/build/view";
import type { DetectedFacts, TargetConfig } from "@/lib/config/target-config";
import { defaultRunner } from "@/lib/evidence/git";

const FACTS: DetectedFacts = {
  packageScripts: { test: "vitest", build: "tsc", lint: "oxlint" },
  packageManager: "pnpm",
  languages: ["TypeScript"],
  languageDirs: { TypeScript: "src" },
  runMethod: "no-runtime",
  instructionFile: { path: "CLAUDE.md", existed: false },
  tools: { semgrep: false, just: false },
  originRemote: null,
  detectedAt: "2026-10-28T00:00:00.000Z",
};

describe("factsSentence", () => {
  test("names languages, package manager, run method and scripts", () => {
    expect(factsSentence(FACTS, "no-runtime")).toBe(
      "TypeScript, pnpm, no compose file, package scripts: test, build, lint",
    );
  });

  test("says the run method is not confirmed when the adapter disagrees", () => {
    const facts = { ...FACTS, runMethod: "compose" as const };
    const sentence = factsSentence(facts, "no-runtime");
    expect(sentence).toContain("run method not confirmed");
    expect(sentence).not.toContain("compose file");
  });

  test("says to detect again when nothing is stored", () => {
    expect(factsSentence(undefined, "no-runtime")).toBe(
      "nothing detected yet; detect again from the Targets page",
    );
  });
});

describe("buildView", () => {
  let store: string;
  let repo: string;
  let deps: HandlerDeps;

  function config(): TargetConfig {
    return {
      id: "demo",
      repoPath: repo,
      studioPath: `${repo}_studio`,
      usage: "run-from-studio",
      label: "Demo",
      task: "run the demo",
      agentInstructionFile: "CLAUDE.md",
      hooksFile: ".claude/settings.json",
      orchestration: { adapter: "no-runtime", handle: {} },
      readiness: [],
      commandAllowlist: [],
      containerEngine: "docker",
      detected: FACTS,
    };
  }

  beforeEach(async () => {
    store = await mkdtemp(join(tmpdir(), "hs-build-store-"));
    repo = await realpath(await mkdtemp(join(tmpdir(), "hs-build-repo-")));
    await defaultRunner("git", ["-C", repo, "init", "-q"]);
    deps = createProductionDeps(store);
    await deps.writeConfig(config());
  });

  afterEach(async () => {
    await rm(store, { recursive: true, force: true });
    await rm(repo, { recursive: true, force: true });
  });

  test("lists every component in build order with schema and unset saved settings", async () => {
    const view = await buildView(deps, "demo");
    expect(view.components.map((c) => c.recommendation.component)).toEqual(buildOrder());
    expect(view.components).toHaveLength(11);
    expect(view.facts).toBe(factsSentence(FACTS, "no-runtime"));
    const hooks = view.components.find((c) => c.recommendation.component === "hooks");
    const schema = hooks?.schema as { oneOf: { properties: { job: { const: string } } }[] };
    expect(schema.oneOf.map((branch) => branch.properties.job.const)).toEqual([
      "control",
      "enrich",
      "observe",
      "handoff",
    ]);
    expect(hooks?.saved).toBeNull();
    expect(hooks?.missing.length).toBeGreaterThan(0);
  });

  test("gives Local Validation the readiness probe list as its schema", async () => {
    const view = await buildView(deps, "demo");
    const lv = view.components.find((c) => c.recommendation.component === "local-validation");
    expect((lv?.schema as { type: string } | undefined)?.type).toBe("array");
  });

  test("throws NotFoundError for an unknown target", async () => {
    await expect(buildView(deps, "nope")).rejects.toBeInstanceOf(NotFoundError);
  });
});
