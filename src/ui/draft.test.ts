import { describe, expect, test } from "vitest";

import type { DraftConfig } from "@/lib/onboarding/detect";
import { draftToConfig, idFromRepoPath, readinessExample, storedIdIn } from "@/ui/draft";

describe("idFromRepoPath", () => {
  test.each([
    ["/work/my-app", "my-app"],
    ["/work/my app/", "my-app"],
    ["/work/.hidden", "hidden"],
    ["/", "target"],
  ])("%s gives %s", (path, id) => {
    expect(idFromRepoPath(path)).toBe(id);
  });
});

describe("draftToConfig", () => {
  test("keeps detected fields, fills the rest empty and leaves out task and orchestration", () => {
    const draft = {
      repoPath: "/work/app",
      studioPath: "/work/app_studio",
      usage: "run-from-studio",
      label: "app",
      agentInstructionFile: "CLAUDE.md",
      orchestration: { adapter: "no-runtime", handle: {} },
      detected: { packageScripts: { test: "vitest" }, languages: ["TypeScript"] },
      candidates: [{ kind: "no-runtime" }],
      ambiguities: ["no instruction file"],
    } as unknown as DraftConfig;
    expect(draftToConfig(draft, "/work/app")).toEqual({
      id: "app",
      repoPath: "/work/app",
      studioPath: "/work/app_studio",
      usage: "run-from-studio",
      label: "app",
      agentInstructionFile: "CLAUDE.md",
      commandAllowlist: [],
      readiness: [],
      detected: { packageScripts: { test: "vitest" }, languages: ["TypeScript"] },
    });
  });

  test("leaves task and orchestration to the form even when detection proposed them", () => {
    const draft: DraftConfig = {
      task: "inventory sql",
      orchestration: { adapter: "compose", handle: { file: "compose.yml", project: "app" } },
      candidates: [],
      ambiguities: [],
    };
    const config = draftToConfig(draft, "/work/app");
    expect(config).not.toHaveProperty("task");
    expect(config).not.toHaveProperty("orchestration");
  });

  test("a draft with no proposals still gets an id, empty allowlist and empty readiness", () => {
    const draft: DraftConfig = { candidates: [], ambiguities: [] };
    expect(draftToConfig(draft, "/work/rust-projects")).toEqual({
      id: "rust-projects",
      repoPath: "/work/rust-projects",
      studioPath: "/work/rust-projects_studio",
      usage: "run-from-studio",
      commandAllowlist: [],
      readiness: [],
    });
  });
});

describe("readinessExample", () => {
  const draft: DraftConfig = { candidates: [], ambiguities: [] };

  test("gives the three probe kinds, with docker as the tool when detection found no engine", () => {
    const example = readinessExample(draft) as { kind: string; run: { command?: string } }[];
    expect(example.map((probe) => probe.kind)).toEqual(["reach", "tool", "normal-operation"]);
    expect(example[1]?.run.command).toBe("docker compose version");
  });

  test("uses the engine detection found", () => {
    const example = readinessExample({ ...draft, containerEngine: "podman" }) as {
      run: { command?: string };
    }[];
    expect(example[1]?.run.command).toBe("podman compose version");
  });
});

describe("storedIdIn", () => {
  test("returns the id when a stored target uses it", () => {
    expect(storedIdIn('{"id":"app"}', ["app", "other"])).toBe("app");
  });

  test.each([
    ['{"id":"new"}', "an id no stored target uses"],
    ['{"id":7}', "a non-string id"],
    ["{}", "no id"],
    ["null", "null"],
    ["{not json", "text that is not JSON"],
  ])("%s gives undefined for %s", (text) => {
    expect(storedIdIn(text, ["app"])).toBeUndefined();
  });
});
