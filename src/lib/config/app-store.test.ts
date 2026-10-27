import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  appStorePaths,
  readAuthoritativeConfig,
  writeAuthoritativeConfig,
  writeMirror,
} from "@/lib/config/app-store";
import type { TargetConfig } from "@/lib/config/target-config";

let root: string;
let repo: string;

function cfgFor(repoPath: string): TargetConfig {
  return {
    id: "t",
    repoPath,
    label: "Target",
    task: "Do the thing",
    agentInstructionFile: "CLAUDE.md",
    hooksFile: ".claude/settings.json",
    orchestration: { adapter: "compose", handle: { file: "compose.yml", project: "p" } },
    readiness: [{ kind: "reach", run: { command: "true" } }],
    commandAllowlist: ["pnpm test"],
    containerEngine: "docker",
  };
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "hs-store-"));
  repo = await mkdtemp(join(tmpdir(), "hs-repo-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(repo, { recursive: true, force: true });
});

describe("appStorePaths", () => {
  test("places config and allowlist under <root>/.harness-studio/targets", () => {
    expect(appStorePaths("t", "/home/u")).toEqual({
      configPath: "/home/u/.harness-studio/targets/t.json",
      allowlistPath: "/home/u/.harness-studio/targets/t.allowlist.json",
    });
  });
});

describe("authoritative config", () => {
  test("round-trips from the app store, not the repo", async () => {
    await writeAuthoritativeConfig(cfgFor(repo), root);
    expect(await readAuthoritativeConfig("t", root)).toEqual(cfgFor(repo));
    await expect(readFile(join(repo, ".work", "harness-studio.json"))).rejects.toThrow();
  });

  test("reading an unknown id throws naming the path", async () => {
    const { configPath } = appStorePaths("nope", root);
    await expect(readAuthoritativeConfig("nope", root)).rejects.toThrow(configPath);
  });

  test("reading a malformed stored config throws naming the failing field", async () => {
    const { configPath } = appStorePaths("t", root);
    await writeAuthoritativeConfig(cfgFor(repo), root);
    const { writeFile } = await import("node:fs/promises");
    await writeFile(configPath, JSON.stringify({ id: "t", repoPath: "/r" }));
    await expect(readAuthoritativeConfig("t", root)).rejects.toThrow(/readiness/);
  });
});

describe("writeMirror", () => {
  test("writes <repo>/.work/harness-studio.json, creating .work", async () => {
    await writeMirror(cfgFor(repo));
    const mirror = JSON.parse(await readFile(join(repo, ".work", "harness-studio.json"), "utf8"));
    expect(mirror).toEqual(cfgFor(repo));
  });
});
