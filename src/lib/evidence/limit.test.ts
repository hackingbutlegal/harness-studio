import { describe, expect, test } from "vitest";

import { limitFrom, provedFrom } from "@/lib/evidence/limit";

const STUDIO = { studioPath: "/code/app_studio", usage: "run-from-studio" } as const;
const COPY = { studioPath: "/code/app_studio", usage: "copy-into-repo" } as const;

describe("provedFrom", () => {
  test("run-from-studio names the studio folder and how to get the same behaviour", () => {
    expect(provedFrom(STUDIO)).toBe(
      "Proved from /code/app_studio with the repo added; start Claude Code there to get the " +
        "same behaviour.",
    );
  });

  test("copy-into-repo says the copy in the repo is unverified", () => {
    expect(provedFrom(COPY)).toBe(
      "Proved the copy in /code/app_studio; a copy you placed in the repo is not verified by " +
        "this check.",
    );
  });
});

describe("limitFrom", () => {
  test("ends the limit with the sentence, as one sentence after a period", () => {
    expect(limitFrom(STUDIO, "nothing was run")).toBe(`nothing was run. ${provedFrom(STUDIO)}`);
  });

  test("does not double a period or keep trailing whitespace", () => {
    expect(limitFrom(COPY, "only content was compared. ")).toBe(
      `only content was compared. ${provedFrom(COPY)}`,
    );
  });
});
