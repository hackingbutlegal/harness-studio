import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  appStorePaths,
  readAuthoritativeConfig,
  readResultHashes,
  readRunRecord,
  removeRunRecord,
  removeTargetFiles,
  writeAuthoritativeConfig,
  writeResultHash,
  writeRunRecord,
} from "@/lib/config/app-store";
import type { TargetConfig } from "@/lib/config/target-config";

let root: string;
let repo: string;

function cfgFor(repoPath: string): TargetConfig {
  return {
    id: "t",
    repoPath,
    studioPath: `${repoPath}_studio`,
    usage: "run-from-studio",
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
      labRunPath: "/home/u/.harness-studio/targets/t.lab-run.json",
      resultHashesPath: "/home/u/.harness-studio/targets/t.results.json",
    });
  });
});

describe("result hashes", () => {
  const HASH = "a".repeat(64);

  test("are empty before any result is written and keep each component's latest hash", async () => {
    expect(await readResultHashes("t", root)).toEqual({});
    await writeResultHash("t", "local-validation", HASH, root);
    await writeResultHash("t", "context-management", "b".repeat(64), root);
    await writeResultHash("t", "local-validation", "c".repeat(64), root);
    expect(await readResultHashes("t", root)).toEqual({
      "local-validation": "c".repeat(64),
      "context-management": "b".repeat(64),
    });
  });

  test("refuse a malformed hash file with its path", async () => {
    const { resultHashesPath } = appStorePaths("t", root);
    await mkdir(dirname(resultHashesPath), { recursive: true });
    await writeFile(resultHashesPath, JSON.stringify({ "local-validation": "nope" }), "utf8");
    await expect(readResultHashes("t", root)).rejects.toThrow(
      /Invalid result hashes at .*t\.results\.json/,
    );
    await writeFile(resultHashesPath, "{", "utf8");
    await expect(readResultHashes("t", root)).rejects.toThrow(/Invalid JSON in result hashes/);
  });

  test("refuse to record a malformed hash", async () => {
    await expect(writeResultHash("t", "local-validation", "short", root)).rejects.toThrow();
  });
});

describe("target id validation", () => {
  test.each(["..", "../../x", "a/b", "/etc/passwd", ""])("appStorePaths rejects %j", (id) => {
    expect(() => appStorePaths(id, root)).toThrow(/Invalid target id/);
  });

  test("readAuthoritativeConfig rejects a traversal id", async () => {
    await expect(readAuthoritativeConfig("../../x", root)).rejects.toThrow(/Invalid target id/);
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

  test("reading invalid JSON throws naming the path", async () => {
    const { configPath } = appStorePaths("t", root);
    await writeAuthoritativeConfig(cfgFor(repo), root);
    await writeFile(configPath, "{not json");
    await expect(readAuthoritativeConfig("t", root)).rejects.toThrow(
      `Invalid JSON in target config at ${configPath}`,
    );
  });

  test("reading a config whose id differs from the requested id throws", async () => {
    const { configPath } = appStorePaths("other", root);
    await writeAuthoritativeConfig(cfgFor(repo), root);
    await writeFile(configPath, JSON.stringify(cfgFor(repo)));
    await expect(readAuthoritativeConfig("other", root)).rejects.toThrow(
      /has id t, expected other/,
    );
  });

  test("writing leaves no temp file behind", async () => {
    await writeAuthoritativeConfig(cfgFor(repo), root);
    const files = await readdir(join(root, ".harness-studio", "targets"));
    expect(files).toEqual(["t.json"]);
  });

  test("reading a malformed stored config throws naming the failing field", async () => {
    const { configPath } = appStorePaths("t", root);
    await writeAuthoritativeConfig(cfgFor(repo), root);
    await writeFile(configPath, JSON.stringify({ id: "t", repoPath: "/r" }));
    await expect(readAuthoritativeConfig("t", root)).rejects.toThrow(/readiness/);
  });
});

describe("lab run record", () => {
  const record = { runId: "r1", startedAt: "2026-10-27T12:00:00.000Z", jobId: "j1" };

  test("is absent until written, round-trips, and is removed", async () => {
    expect(await readRunRecord("t", root)).toBeUndefined();
    await writeRunRecord("t", record, root);
    expect(await readRunRecord("t", root)).toEqual(record);
    await removeRunRecord("t", root);
    expect(await readRunRecord("t", root)).toBeUndefined();
    await removeRunRecord("t", root);
  });

  test("a malformed record throws naming its path", async () => {
    await writeRunRecord("t", record, root);
    const { labRunPath } = appStorePaths("t", root);
    await writeFile(labRunPath, '{"runId":"../x"}', "utf8");
    await expect(readRunRecord("t", root)).rejects.toThrow(labRunPath);
    await writeFile(labRunPath, "not json", "utf8");
    await expect(readRunRecord("t", root)).rejects.toThrow("Invalid JSON");
  });

  test("rejects a non-slug target id", async () => {
    await expect(readRunRecord("../x", root)).rejects.toThrow(/Invalid target id/);
  });
});

describe("removeTargetFiles", () => {
  const record = { runId: "r1", startedAt: "2026-10-27T12:00:00.000Z", jobId: "j1" };

  test("removes the config, run record and result hashes and nothing else", async () => {
    await writeAuthoritativeConfig(cfgFor(repo), root);
    await writeRunRecord("t", record, root);
    await writeResultHash("t", "hooks", "a".repeat(64), root);
    await writeAuthoritativeConfig({ ...cfgFor(repo), id: "other" }, root);
    await removeTargetFiles("t", root);
    const dir = dirname(appStorePaths("t", root).configPath);
    expect(await readdir(dir)).toEqual(["other.json"]);
    expect(await readRunRecord("t", root)).toBeUndefined();
    expect(await readResultHashes("t", root)).toEqual({});
  });

  test("is fine when nothing is stored", async () => {
    await expect(removeTargetFiles("t", root)).resolves.toBeUndefined();
  });

  test("rejects a non-slug target id", async () => {
    await expect(removeTargetFiles("../x", root)).rejects.toThrow(/Invalid target id/);
  });
});
