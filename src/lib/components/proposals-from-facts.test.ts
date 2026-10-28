import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { contextManagementConfigSchema } from "@/lib/components/context-management/config";
import type { ContextManagementConfig } from "@/lib/components/context-management/config";
import { proposeSettings as contextProposal } from "@/lib/components/context-management/guide";
import { deterministicToolsConfigSchema } from "@/lib/components/deterministic-tools/config";
import type { DeterministicToolsConfig } from "@/lib/components/deterministic-tools/config";
import { proposeSettings as scanProposal } from "@/lib/components/deterministic-tools/guide";
import { EXAMPLE_CONFIG as SCAN_EXAMPLE } from "@/lib/components/deterministic-tools/config";
import { externalIntegrationsConfigSchema } from "@/lib/components/external-integrations/config";
import { proposeSettings as externalProposal } from "@/lib/components/external-integrations/guide";
import { proposeSettings as validationProposal } from "@/lib/components/local-validation/guide";
import { proposeSettings as memoryProposal } from "@/lib/components/memory/guide";
import { operationalInterfacesConfigSchema } from "@/lib/components/operational-interfaces/config";
import type { OperationalInterfacesConfig } from "@/lib/components/operational-interfaces/config";
import { proposeSettings as interfacesProposal } from "@/lib/components/operational-interfaces/guide";
import { factsWith, targetWith } from "@/lib/components/test-detected";
import type { ReadinessProbe } from "@/lib/config/target-config";

const SCRIPTS = { test: "vitest", build: "tsc", lint: "oxlint", dev: "next dev" };
const pnpm = factsWith({ packageManager: "pnpm", packageScripts: SCRIPTS });

describe("Operational Interfaces proposal", () => {
  test("proposes recipes for matching scripts; only read-only ones are safe", () => {
    const proposal = interfacesProposal(targetWith({ detected: pnpm }));
    const settings = proposal.settings as OperationalInterfacesConfig;
    expect(settings.commands).toEqual([
      { name: "test", command: "pnpm test", description: "Run the test suite", safe: true },
      { name: "lint", command: "pnpm lint", description: "Run the linter", safe: true },
      { name: "build", command: "pnpm build", description: "Build the app" },
    ]);
    expect(proposal.sources["/commands/0/command"]).toBe("detected");
    expect(proposal.sources["/commands/0/description"]).toBe("default");
    expect(operationalInterfacesConfigSchema.safeParse(settings).success).toBe(true);
  });

  test("compose adds a default-tagged log tail before build", () => {
    const proposal = interfacesProposal(targetWith({ detected: pnpm, adapter: "compose" }));
    const names = (proposal.settings as OperationalInterfacesConfig).commands.map((c) => c.name);
    expect(names).toEqual(["test", "lint", "logs", "build"]);
    expect(proposal.sources["/commands/2/command"]).toBe("default");
    expect(proposal.sources["/commands/3/command"]).toBe("detected");
  });

  test("without detected facts or matching scripts it keeps the defaults", () => {
    for (const cfg of [
      targetWith(),
      targetWith({ detected: factsWith({ packageScripts: { dev: "x" } }) }),
    ]) {
      const proposal = interfacesProposal(cfg);
      expect(Object.values(proposal.sources).every((s) => s === "default")).toBe(true);
      expect((proposal.settings as OperationalInterfacesConfig).commands).toHaveLength(2);
    }
  });
});

describe("Context Management proposal", () => {
  test("no-runtime with a test script adds a detected test-failures filter", () => {
    const proposal = contextProposal(targetWith({ detected: pnpm }));
    const settings = proposal.settings as ContextManagementConfig;
    expect(settings.filters.map((f) => f.name)).toEqual([
      "changed-files",
      "recent-commits",
      "test-failures",
    ]);
    expect(settings.filters[2]?.command).toBe("pnpm test");
    expect(proposal.sources["/filters/2/command"]).toBe("detected");
    expect(contextManagementConfigSchema.safeParse(settings).success).toBe(true);
  });

  test("compose, or no test script, keeps the default filters", () => {
    const compose = contextProposal(targetWith({ detected: pnpm, adapter: "compose" }));
    expect((compose.settings as ContextManagementConfig).filters).toHaveLength(2);
    const noTest = contextProposal(targetWith({ detected: factsWith() }));
    expect((noTest.settings as ContextManagementConfig).filters).toHaveLength(2);
  });
});

describe("Local Validation proposal", () => {
  test("no-runtime with a test script probes the package manager and the tests", () => {
    const proposal = validationProposal(targetWith({ detected: pnpm }));
    expect(proposal.settings).toEqual([
      { kind: "tool", run: { command: "pnpm --version" } },
      { kind: "normal-operation", run: { command: "pnpm test" } },
    ] satisfies ReadinessProbe[]);
    expect(proposal.sources["/0/run/command"]).toBe("detected");
    expect(proposal.sources["/1/run/command"]).toBe("detected");
  });

  test("compose keeps the example probes, all default", () => {
    const proposal = validationProposal(targetWith({ detected: pnpm, adapter: "compose" }));
    expect((proposal.settings as ReadinessProbe[]).map((p) => p.kind)).toEqual([
      "reach",
      "tool",
      "normal-operation",
    ]);
    expect(Object.values(proposal.sources).every((s) => s === "default")).toBe(true);
  });

  test("no-runtime without a test script keeps the example", () => {
    const proposal = validationProposal(targetWith({ detected: factsWith() }));
    expect((proposal.settings as ReadinessProbe[]).map((p) => p.kind)).toContain("reach");
  });
});

describe("Deterministic Tools proposal", () => {
  let repo = "";
  beforeEach(async () => {
    repo = await mkdtemp(join(tmpdir(), "scan-proposal-"));
  });
  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  test("TypeScript gets its template over the src directory when it exists", async () => {
    await mkdir(join(repo, "src"));
    const proposal = scanProposal(
      targetWith({ repoPath: repo, detected: factsWith({ languages: ["TypeScript"] }) }),
    );
    const settings = proposal.settings as DeterministicToolsConfig;
    expect(settings.extensions).toEqual([".ts", ".tsx"]);
    expect(settings.paths).toEqual(["src"]);
    expect(settings.rule.languages).toEqual(["ts"]);
    expect(proposal.sources["/paths/0"]).toBe("detected");
    expect(proposal.sources["/extensions/1"]).toBe("detected");
    expect(proposal.sources["/rule/patterns/0"]).toBe("default");
    expect(deterministicToolsConfigSchema.safeParse(settings).success).toBe(true);
  });

  test("without a source directory the whole repo is scanned and the path is a default", () => {
    const proposal = scanProposal(
      targetWith({ repoPath: repo, detected: factsWith({ languages: ["Python"] }) }),
    );
    expect((proposal.settings as DeterministicToolsConfig).paths).toEqual(["."]);
    expect(proposal.sources["/paths/0"]).toBe("default");
  });

  test("no language with a template proposes the C# example, all default", () => {
    for (const languages of [[], ["Ruby"]]) {
      const proposal = scanProposal(targetWith({ detected: factsWith({ languages }) }));
      expect(proposal.settings).toEqual(SCAN_EXAMPLE);
      expect(Object.values(proposal.sources).every((s) => s === "default")).toBe(true);
    }
  });
});

describe("Memory proposal", () => {
  test("the first thread asks the target's task", () => {
    const proposal = memoryProposal(targetWith({ task: "find auth flaws" }));
    expect(proposal.settings).toMatchObject({ seed: { question: "find auth flaws" } });
    expect(proposal.sources["/seed/question"]).toBe("detected");
    expect(proposal.sources["/threadsDir"]).toBe("default");
  });
});

describe("External Integrations proposal", () => {
  test("pins the slug from a GitHub origin remote", () => {
    const detected = factsWith({ originRemote: "git@github.com:o/r.git" });
    const proposal = externalProposal(targetWith({ detected }));
    expect(proposal.settings).toMatchObject({ slug: "o/r" });
    expect(proposal.sources["/slug"]).toBe("detected");
    expect(externalIntegrationsConfigSchema.safeParse(proposal.settings).success).toBe(true);
  });

  test.each([null, "https://gitlab.com/o/r.git"])("remote %s keeps the example", (originRemote) => {
    const proposal = externalProposal(targetWith({ detected: factsWith({ originRemote }) }));
    expect(proposal.settings).not.toHaveProperty("slug");
    expect(Object.values(proposal.sources).every((s) => s === "default")).toBe(true);
  });
});
