import { describe, expect, test } from "vitest";

import { harnessRunDirs, studioPathFor, studioPathProblem } from "@/lib/config/studio";

describe("studioPathFor", () => {
  test("appends _studio to the repo directory's name, as a sibling", () => {
    expect(studioPathFor("/code/app")).toBe("/code/app_studio");
    expect(studioPathFor("/code/app/")).toBe("/code/app_studio");
  });
});

describe("studioPathProblem", () => {
  test("accepts the derived sibling and refuses anything else", () => {
    expect(studioPathProblem("/code/app", "/code/app_studio")).toBeUndefined();
    expect(studioPathProblem("/code/app", "/code/other_studio")).toMatch(
      /must be \/code\/app_studio/,
    );
    expect(studioPathProblem("/code/app", "app_studio")).toMatch(/absolute/);
    expect(studioPathProblem("/code/app", "/code/app/app_studio")).toMatch(/must be/);
  });
});

describe("harnessRunDirs", () => {
  test("runs from the studio folder with the repo added and evidence under its .work", () => {
    expect(harnessRunDirs({ repoPath: "/code/app", studioPath: "/code/app_studio" })).toEqual({
      cwd: "/code/app_studio",
      addDirs: ["/code/app"],
      workDir: "/code/app_studio/.work",
    });
  });
});
