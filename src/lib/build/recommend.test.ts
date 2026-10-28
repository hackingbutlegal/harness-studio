import { describe, expect, test } from "vitest";

import { buildOrder, recommend } from "@/lib/build/recommend";
import { parseTargetConfig, type DetectedFacts } from "@/lib/config/target-config";

const detected: DetectedFacts = {
  packageScripts: { test: "vitest", build: "next build" },
  packageManager: "pnpm",
  languages: ["TypeScript"],
  languageDirs: { TypeScript: "src" },
  runMethod: "no-runtime",
  instructionFile: { path: "CLAUDE.md", existed: true },
  tools: { semgrep: false, just: false },
  originRemote: "git@github.com:acme/app.git",
  detectedAt: "2026-10-28T00:00:00.000Z",
};

function config(extra: Record<string, unknown> = {}) {
  return parseTargetConfig({
    id: "demo",
    repoPath: "/tmp/demo",
    studioPath: "/tmp/demo_studio",
    usage: "run-from-studio",
    label: "Demo",
    task: "check",
    agentInstructionFile: "CLAUDE.md",
    hooksFile: ".claude/settings.json",
    orchestration: { adapter: "no-runtime", handle: {} },
    readiness: [],
    commandAllowlist: [],
    containerEngine: "docker",
    ...extra,
  });
}

function find(list: ReturnType<typeof recommend>, name: string) {
  const entry = list.find((item) => item.component === name);
  if (entry === undefined) throw new Error(`missing ${name}`);
  return entry;
}

describe("buildOrder", () => {
  test("places dependencies first", () => {
    const order = buildOrder();
    expect(order[0]).toBe("local-validation");
    expect(order).toHaveLength(11);
    expect(order.indexOf("hooks")).toBeLessThan(order.indexOf("telemetry"));
    expect(order.indexOf("telemetry")).toBeLessThan(order.indexOf("model-routing"));
    expect(order.indexOf("local-validation")).toBeLessThan(order.indexOf("security-boundaries"));
  });
});

describe("recommend", () => {
  test("without detected facts lists every component with a reason", () => {
    const list = recommend(config(), new Set());
    expect(list).toHaveLength(11);
    expect(list.every((item) => item.because.length > 0 && item.gives.length > 0)).toBe(true);
    expect(find(list, "deterministic-tools").include).toBe("yes");
  });

  test("external integrations are off only when detection finds no remote and no slug", () => {
    const noRemote = { ...detected, originRemote: null };
    const off = find(recommend(config({ detected: noRemote }), new Set()), "external-integrations");
    expect(off.include).toBe("no");
    expect(off.because.length).toBeGreaterThan(0);
    expect(find(recommend(config({ detected }), new Set()), "external-integrations").include).toBe(
      "yes",
    );
    const withSlug = config({
      detected: noRemote,
      components: { "external-integrations": { question: "q", slug: "acme/app" } },
    });
    expect(find(recommend(withSlug, new Set()), "external-integrations").include).toBe("yes");
  });

  test("missing semgrep makes deterministic tools optional", () => {
    const entry = find(recommend(config({ detected }), new Set()), "deterministic-tools");
    expect(entry.include).toBe("optional");
    expect(entry.because).toContain("semgrep is not installed");
  });

  test("skills and model routing are always optional", () => {
    const list = recommend(config(), new Set());
    expect(find(list, "skills").include).toBe("optional");
    expect(find(list, "model-routing").include).toBe("optional");
  });

  test("reasons name scripts, run method and dependencies", () => {
    const list = recommend(config({ detected }), new Set());
    expect(find(list, "operational-interfaces").because).toBe(
      "package.json has scripts: test, build",
    );
    expect(find(list, "local-validation").because).toBe(
      "no compose file, so readiness uses commands",
    );
    expect(find(list, "telemetry").because).toBe("needs Hooks, which is listed above");
    const compose = config({ orchestration: { adapter: "compose", handle: { file: "dc.yml" } } });
    expect(find(recommend(compose, new Set()), "local-validation").because).toBe(
      "compose file dc.yml runs the app",
    );
  });

  test("built mirrors the set", () => {
    const list = recommend(config(), new Set(["hooks"]));
    expect(find(list, "hooks").built).toBe(true);
    expect(find(list, "memory").built).toBe(false);
  });
});
