/**
 * The harness inventory snapshot taken before the baseline run: which harness files exist,
 * read from files only. It is what the report later compares the current state against.
 */
import type { Inventory } from "@/lib/baseline/record";
import type { Component } from "@/lib/components/types";
import type { TargetConfig } from "@/lib/config/target-config";
import { hasMarkerBlock } from "@/lib/generation/markers";
import { hooksProblem, parseSettings, type HooksMap } from "@/lib/generation/hooks-file";

/** File reads the snapshot needs, scoped to one repo. */
export interface InventoryIo {
  readFile: (rel: string) => Promise<string | null>;
  /** Reads a file under the target repo. */
  readTarget: (rel: string) => Promise<string | null>;
  /** Entry names of a repo directory, or null when it does not exist. */
  listDir: (rel: string) => Promise<string[] | null>;
}

const OPEN_MARKER = /<!-- harness-studio:([a-z0-9][a-z0-9-]*) -->/g;

/** Names of the well-formed `harness-studio:*` marker blocks in an instruction file. */
export function markerBlocks(content: string): string[] {
  const names = new Set([...content.matchAll(OPEN_MARKER)].map((m) => m[1] ?? ""));
  return [...names].filter((name) => {
    try {
      return hasMarkerBlock(content, name);
    } catch {
      // A malformed block is not a built block; `missing()` names it for the user.
      return false;
    }
  });
}

function hookEvents(text: string | null): { events: string[]; problem: string | null } {
  let settings: Record<string, unknown>;
  try {
    settings = parseSettings(text);
  } catch (error) {
    return { events: [], problem: error instanceof Error ? error.message : String(error) };
  }
  const problem = hooksProblem(settings);
  if (problem !== null) return { events: [], problem };
  const hooks = (settings["hooks"] as HooksMap | undefined) ?? {};
  return {
    events: Object.keys(hooks).filter((e) => (hooks[e as keyof HooksMap] ?? []).length > 0),
    problem,
  };
}

function lineCount(text: string | null): number | null {
  if (text === null) return null;
  return text.split("\n").filter((line) => line.trim() !== "").length;
}

async function builtComponents(
  cfg: TargetConfig,
  io: InventoryIo,
  components: readonly Component[],
): Promise<string[]> {
  const built: string[] = [];
  for (const component of components) {
    try {
      const missing = await component.missing({
        cfg,
        readFile: io.readFile,
        readTarget: io.readTarget,
      });
      if (missing.length === 0) built.push(component.name);
    } catch {
      // A component whose files cannot be checked is recorded as not built, never as built.
    }
  }
  return built;
}

/**
 * Snapshots the harness files present in the target repo.
 *
 * Args:
 *   cfg: The target config; names the instruction and hooks files.
 *   io: Repo-scoped file reads.
 *   components: The registered components; one counts as built when its `missing()` is empty.
 *
 * Returns:
 *   The inventory. Reads files only; runs nothing.
 */
export async function snapshotInventory(
  cfg: TargetConfig,
  io: InventoryIo,
  components: readonly Component[],
): Promise<Inventory> {
  const instruction = await io.readFile(cfg.agentInstructionFile);
  const hooksText = await io.readFile(cfg.hooksFile);
  const skills = (await io.listDir(".claude/skills")) ?? [];
  return {
    instruction_file: {
      path: cfg.agentInstructionFile,
      present: instruction !== null,
      marker_blocks: instruction === null ? [] : markerBlocks(instruction),
    },
    hooks_file: { path: cfg.hooksFile, present: hooksText !== null, ...hookEvents(hooksText) },
    readiness_script: (await io.readFile("scripts/readiness.sh")) !== null,
    threads_index: (await io.readFile("threads/index.md")) !== null,
    ledger_lines: lineCount(await io.readFile(".work/telemetry/ledger.jsonl")),
    skills: skills.toSorted(),
    components_built: await builtComponents(cfg, io, components),
  };
}
