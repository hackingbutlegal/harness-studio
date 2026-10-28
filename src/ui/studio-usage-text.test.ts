import { describe, expect, test } from "vitest";

import { USAGE_MODES, USAGE_SUMMARY } from "@/lib/config/studio";
import {
  USAGE_OPTIONS,
  copyIntoRepoCommand,
  nextStep,
  runFromStudioCommand,
  shellWord,
  usageOption,
} from "@/ui/studio-usage-text";

describe("USAGE_OPTIONS", () => {
  test("names every mode once, with its summary and at least two implications", () => {
    expect(USAGE_OPTIONS.map((option) => option.mode)).toEqual([...USAGE_MODES]);
    for (const option of USAGE_OPTIONS) {
      expect(option.summary).toBe(USAGE_SUMMARY[option.mode]);
      expect(option.implications.length).toBeGreaterThanOrEqual(2);
    }
  });

  test("usageOption finds a mode and refuses an unknown one", () => {
    expect(usageOption("copy-into-repo").label).toMatch(/copy/i);
    expect(() => usageOption("other" as "copy-into-repo")).toThrow(/unknown usage mode other/);
  });
});

describe("shellWord", () => {
  test.each([
    ["/Users/me/code/app_studio", "/Users/me/code/app_studio"],
    ["/Users/me/my code/app", "'/Users/me/my code/app'"],
    ["/tmp/it's", String.raw`'/tmp/it'\''s'`],
    ["/tmp/$HOME", "'/tmp/$HOME'"],
  ])("%s becomes %s", (path, word) => {
    expect(shellWord(path)).toBe(word);
  });
});

describe("commands", () => {
  test("run-from-studio starts Claude Code in the studio folder with the repo added", () => {
    expect(runFromStudioCommand("/code/app_studio", "/code/app")).toBe(
      "cd /code/app_studio && claude --add-dir /code/app",
    );
  });

  test("copy-into-repo copies the studio folder but not the app's state", () => {
    expect(copyIntoRepoCommand("/code/app_studio", "/code/app")).toBe(
      "rsync -a --exclude .work --exclude .code-graph /code/app_studio/ /code/app/",
    );
  });

  test("paths with spaces are quoted in both commands", () => {
    expect(runFromStudioCommand("/my code/app_studio", "/my code/app")).toBe(
      "cd '/my code/app_studio' && claude --add-dir '/my code/app'",
    );
    expect(copyIntoRepoCommand("/my code/app_studio", "/my code/app")).toContain(
      "'/my code/app_studio/' '/my code/app/'",
    );
  });
});

describe("nextStep", () => {
  test("run-from-studio gives the claude command and no warning", () => {
    const step = nextStep("run-from-studio", "/code/app_studio", "/code/app");
    expect(step.command).toBe("cd /code/app_studio && claude --add-dir /code/app");
    expect(step.warning).toBeNull();
  });

  test("copy-into-repo gives the rsync line and warns that the copy is unverified", () => {
    const step = nextStep("copy-into-repo", "/code/app_studio", "/code/app");
    expect(step.command).toMatch(/^rsync -a --exclude \.work --exclude \.code-graph /);
    expect(step.warning).toMatch(/does not verify the copied files/);
  });
});
