import { describe, expect, test } from "vitest";

import {
  harnessRunDirs,
  studioOrdinal,
  studioPathFor,
  studioPathProblem,
} from "@/lib/config/studio";

describe("studioPathFor", () => {
  test("appends _studio to the repo directory's name, as a sibling", () => {
    expect(studioPathFor("/code/app")).toBe("/code/app_studio");
    expect(studioPathFor("/code/app/")).toBe("/code/app_studio");
  });

  test("numbers the sibling from the second ordinal on", () => {
    expect(studioPathFor("/code/app", 1)).toBe("/code/app_studio");
    expect(studioPathFor("/code/app", 2)).toBe("/code/app_studio_2");
    expect(studioPathFor("/code/app", 10)).toBe("/code/app_studio_10");
  });
});

describe("studioOrdinal", () => {
  test.each([
    ["/code/app_studio", 1],
    ["/code/app_studio_2", 2],
    ["/code/app_studio_37", 37],
    ["/code/app_studio_1", undefined],
    ["/code/app_studio_02", undefined],
    ["/code/app_studio_", undefined],
    ["/code/app_studio_x", undefined],
    ["/code/app_studiox", undefined],
    ["/code/other_studio", undefined],
  ])("%s is ordinal %s", (path, ordinal) => {
    expect(studioOrdinal("/code/app", path)).toBe(ordinal);
  });
});

describe("studioPathProblem", () => {
  test("accepts the derived sibling, plain or numbered, and refuses anything else", () => {
    expect(studioPathProblem("/code/app", "/code/app_studio")).toBeUndefined();
    expect(studioPathProblem("/code/app", "/code/app_studio_2")).toBeUndefined();
    expect(studioPathProblem("/code/app", "/code/app_studio_1")).toMatch(/must be/);
    expect(studioPathProblem("/code/app", "/code/other_studio")).toMatch(
      /must be \/code\/app_studio or \/code\/app_studio_2/,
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
