import { describe, expect, test } from "vitest";

import type { DraftConfig } from "@/lib/onboarding/detect";
import { draftToConfig, idFromRepoPath } from "@/ui/draft";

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
  test("keeps detected fields, fills the rest empty and drops detection notes", () => {
    const draft = {
      repoPath: "/work/app",
      label: "app",
      agentInstructionFile: "CLAUDE.md",
      orchestration: { adapter: "no-runtime", handle: {} },
      candidates: [{ kind: "no-runtime" }],
      ambiguities: ["no instruction file"],
    } as unknown as DraftConfig;
    expect(draftToConfig(draft, "/work/app")).toEqual({
      id: "app",
      repoPath: "/work/app",
      label: "app",
      task: "",
      agentInstructionFile: "CLAUDE.md",
      orchestration: { adapter: "no-runtime", handle: {} },
      commandAllowlist: [],
      readiness: [],
    });
  });
});
