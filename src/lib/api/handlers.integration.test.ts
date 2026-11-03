import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { createHandlers, createProductionDeps } from "@/lib/api/handlers";
import type { Adapter, ProbeResult } from "@/lib/adapters/types";
import { writeAuthoritativeConfig } from "@/lib/config/app-store";
import { studioPathFor } from "@/lib/config/studio";
import type { TargetConfig } from "@/lib/config/target-config";
import { defaultRunner, type Runner } from "@/lib/evidence/git";

const OK = { ok: true } as const;

const PROBES: ProbeResult[] = [
  { kind: "reach", ok: true, output: "HTTP 200" },
  { kind: "tool", ok: true, output: "psql 16" },
  { kind: "normal-operation", ok: true, output: '{"error":"bad_credentials"}' },
];

const fakeAdapter: Adapter = {
  start: async (_cfg, runId) => ({ runId, label: `io.harness-studio.run=${runId}` }),
  stop: async () => {},
  status: async () => ({ running: true, detail: "no-runtime" }),
  readiness: async () => PROBES,
};

/** Real git; docker answers `--version`; podman, curl and anything else are absent. */
const run: Runner = async (cmd, args, opts) => {
  if (cmd === "git") return defaultRunner(cmd, args, opts);
  if (cmd === "docker" && args.join(" ") === "--version") {
    return { code: 0, stdout: "Docker version 27", stderr: "" };
  }
  return { code: 127, stdout: "", stderr: `${cmd}: not available in this test` };
};

let store: string;
let repo: string;
let studio: string;

async function git(...args: string[]): Promise<string> {
  const result = await defaultRunner("git", ["-C", repo, ...args]);
  if (result.code !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

beforeEach(async () => {
  store = await mkdtemp(join(tmpdir(), "hs-int-store-"));
  repo = await realpath(await mkdtemp(join(tmpdir(), "hs-int-repo-")));
  studio = studioPathFor(repo);
  await git("init", "-q");
  await writeFile(join(repo, "README.md"), "# target\n", "utf8");
  await git("add", "README.md");
  const identity = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
  await git(...identity, "-c", "commit.gpgsign=false", "commit", "-q", "-m", "init");
});

afterEach(async () => {
  await rm(store, { recursive: true, force: true });
  await rm(repo, { recursive: true, force: true });
  await rm(studio, { recursive: true, force: true });
});

function confirmedConfig(draft: Partial<TargetConfig>): TargetConfig {
  const { label, agentInstructionFile, hooksFile, orchestration, containerEngine } = draft;
  if (label === undefined || agentInstructionFile === undefined || hooksFile === undefined) {
    throw new Error(`draft is missing fields: ${JSON.stringify(draft)}`);
  }
  if (orchestration === undefined || containerEngine === undefined) {
    throw new Error(`draft has no orchestration or engine: ${JSON.stringify(draft)}`);
  }
  return {
    id: "target",
    repoPath: repo,
    studioPath: studioPathFor(repo),
    usage: "run-from-studio",
    label,
    task: "validate locally",
    agentInstructionFile,
    hooksFile,
    orchestration,
    readiness: [{ kind: "reach", run: { command: "true" } }],
    commandAllowlist: ["true"],
    containerEngine,
  };
}

describe("production handlers end to end", () => {
  test("onboard, confirm, plan, apply and evaluate leave the expected files", async () => {
    const handlers = createHandlers({
      ...createProductionDeps(store),
      run,
      getAdapter: () => fakeAdapter,
    });
    const cfg = confirmedConfig(await handlers.handleOnboard({ repoPath: repo }));
    expect(cfg.agentInstructionFile).toBe("CLAUDE.md");

    expect(await handlers.handleConfirm({ confirm: cfg }, OK)).toEqual({ stored: cfg, notes: [] });
    const stored = join(store, ".harness-studio", "targets", "target.json");
    expect(JSON.parse(await readFile(stored, "utf8"))).toEqual(cfg);
    const mirror = await readFile(join(studio, ".work", "harness-studio.json"), "utf8");
    expect(JSON.parse(mirror)).toEqual(cfg);
    const exclude = await readFile(join(repo, ".git", "info", "exclude"), "utf8").catch(() => "");
    expect(exclude).not.toMatch(/\.work/);

    const plan = await handlers.handlePlan(
      { targetId: "target", component: "local-validation" },
      OK,
    );
    if ("refused" in plan) throw new Error(`plan refused: ${plan.reason}`);
    const applied = await handlers.handleApply({ targetId: "target", planId: plan.id }, OK);
    expect(applied).toEqual({ applied: plan.changes.map((c) => c.path) });
    const instructions = await readFile(join(studio, "CLAUDE.md"), "utf8");
    expect(instructions).toContain("<!-- harness-studio:local-validation -->");
    for (const script of ["lab-up", "readiness", "stop"]) {
      expect(await readFile(join(studio, "scripts", `${script}.sh`), "utf8")).toContain("set -euo");
    }

    const record = await handlers.handleEvaluate(
      { targetId: "target", component: "local-validation" },
      OK,
    );
    if ("refused" in record) throw new Error(`evaluate refused: ${record.reason}`);
    expect(record.state).toBe("established");
    const head = await git("rev-parse", "HEAD");
    const resultPath = join(studio, ".work", "results", "local-validation.json");
    const result = JSON.parse(await readFile(resultPath, "utf8"));
    expect(result).toMatchObject({ state: "established", targetRevision: head });
    const setup = await readFile(join(studio, ".work", "setup-record.md"), "utf8");
    expect(setup).toContain(`target_revision: ${head}`);
    expect(setup).toContain("- reach probe ok: HTTP 200");

    expect(await git("status", "--porcelain", "--untracked-files=all")).toBe("");
  });
});

describe("production handlers against a hostile target repo", () => {
  test("planted mirror and mirror.tmp symlinks in the studio folder cannot redirect the write", async () => {
    const victim = join(store, "victim.txt");
    await writeFile(victim, "precious\n", "utf8");
    await mkdir(join(studio, ".work"), { recursive: true });
    await symlink(victim, join(studio, ".work", "harness-studio.json.tmp"));
    await symlink(victim, join(studio, ".work", "harness-studio.json"));

    const handlers = createHandlers({
      ...createProductionDeps(store),
      run,
      getAdapter: () => fakeAdapter,
    });
    const cfg = confirmedConfig(await handlers.handleOnboard({ repoPath: repo }));
    await writeAuthoritativeConfig(cfg, store);
    await expect(handlers.handleConfirm({ confirm: cfg, replace: true }, OK)).rejects.toThrow(
      ".work/harness-studio.json",
    );
    expect(await readFile(victim, "utf8")).toBe("precious\n");
  });
});
