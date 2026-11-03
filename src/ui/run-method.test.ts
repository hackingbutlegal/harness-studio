import { describe, expect, test } from "vitest";

import type { Candidate, DraftConfig } from "@/lib/onboarding/detect";
import {
  initialRunForm,
  mergeRunForm,
  missingFields,
  runMethodOptions,
  selectMethod,
  unsupportedLines,
} from "@/ui/run-method";

function candidate(kind: Candidate["kind"], path: string): Candidate {
  return { kind, path, tracked: true, note: "" };
}

function draftOf(candidates: Candidate[], extra: Partial<DraftConfig> = {}): DraftConfig {
  return { candidates, ambiguities: [], ...extra };
}

const NONE = draftOf([]);
const PACKAGE_ONLY = draftOf([candidate("package-task", "package.json")]);
const DOCKERFILE_AND_SCRIPT = draftOf([
  candidate("dockerfile", "Dockerfile"),
  candidate("dev-script", "scripts/dev.sh"),
]);
const TWO_COMPOSE = draftOf([
  candidate("compose", "docker-compose.yml"),
  candidate("compose", "deploy/compose.yml"),
  candidate("dockerfile", "Dockerfile"),
]);
const PROPOSED_COMPOSE = draftOf([candidate("compose", "deploy/compose.yml")], {
  orchestration: { adapter: "compose", handle: { file: "deploy/compose.yml", project: "shop" } },
});
const PROPOSED_NO_RUNTIME = draftOf([candidate("no-runtime", "")], {
  orchestration: { adapter: "no-runtime", handle: {} },
});

describe("runMethodOptions", () => {
  test("a repo with no candidates offers only no managed runtime", () => {
    const options = runMethodOptions(NONE);
    expect(options.map((o) => o.key)).toEqual(["no-runtime"]);
    expect(options[0]?.label).toMatch(/^No managed runtime: you run the app yourself/);
  });

  test("a package task is not an option", () => {
    expect(runMethodOptions(PACKAGE_ONLY).map((o) => o.key)).toEqual(["no-runtime"]);
  });

  test("lists each compose file in order, then no managed runtime", () => {
    const options = runMethodOptions(TWO_COMPOSE);
    expect(options.map((o) => [o.key, o.label]).slice(0, 2)).toEqual([
      ["compose:docker-compose.yml", "Docker Compose: docker-compose.yml"],
      ["compose:deploy/compose.yml", "Docker Compose: deploy/compose.yml"],
    ]);
    expect(options.map((o) => o.key).at(-1)).toBe("no-runtime");
    expect(options).toHaveLength(3);
  });

  test("lists a repeated compose path once", () => {
    const draft = draftOf([
      candidate("compose", "compose.yml"),
      candidate("compose", "compose.yml"),
    ]);
    expect(runMethodOptions(draft)).toHaveLength(2);
  });
});

describe("unsupportedLines", () => {
  test("is empty with no candidates", () => {
    expect(unsupportedLines(NONE)).toEqual([]);
  });

  test("names a package task the studio cannot run yet", () => {
    expect(unsupportedLines(PACKAGE_ONLY)).toEqual([
      "Detected but not supported yet: package-task package.json",
    ]);
  });

  test("skips compose and no-runtime, lists the other kinds once each", () => {
    const draft = draftOf([
      candidate("compose", "compose.yml"),
      candidate("no-runtime", ""),
      candidate("dockerfile", "Dockerfile"),
      candidate("dev-script", "scripts/dev.sh"),
      candidate("makefile-task", "Makefile"),
      candidate("makefile-task", "Makefile"),
      candidate("package-task", "package.json"),
    ]);
    expect(unsupportedLines(draft)).toEqual([
      "Detected but not supported yet: dockerfile Dockerfile",
      "Detected but not supported yet: dev-script scripts/dev.sh",
      "Detected but not supported yet: makefile-task Makefile",
      "Detected but not supported yet: package-task package.json",
    ]);
  });
});

describe("initialRunForm", () => {
  test("several compose files: nothing is chosen and the fields are empty", () => {
    expect(initialRunForm(TWO_COMPOSE)).toEqual({ task: "", method: null, project: "" });
  });

  test.each([
    ["no candidates", NONE],
    ["a package task only", PACKAGE_ONLY],
    ["a Dockerfile and a dev script only", DOCKERFILE_AND_SCRIPT],
  ])("%s: the only option, no managed runtime, is preselected", (_name, draft) => {
    expect(initialRunForm(draft)).toEqual({ task: "", method: "no-runtime", project: "" });
  });

  test("one compose file without a proposal leaves two options and nothing chosen", () => {
    const draft = draftOf([candidate("compose", "compose.yml")]);
    expect(initialRunForm(draft).method).toBeNull();
  });

  test("preselects the proposed compose file with its project name", () => {
    expect(initialRunForm(PROPOSED_COMPOSE)).toEqual({
      task: "",
      method: "compose:deploy/compose.yml",
      project: "shop",
    });
  });

  test("a proposed compose file without a project leaves the name empty", () => {
    const draft = draftOf([candidate("compose", "compose.yml")], {
      orchestration: { adapter: "compose", handle: { file: "compose.yml" } },
    });
    expect(initialRunForm(draft)).toEqual({
      task: "",
      method: "compose:compose.yml",
      project: "",
    });
  });

  test("preselects a proposed no managed runtime", () => {
    expect(initialRunForm(PROPOSED_NO_RUNTIME)).toEqual({
      task: "",
      method: "no-runtime",
      project: "",
    });
  });

  test("ignores a proposal whose compose file is not among the options", () => {
    const draft = draftOf([candidate("compose", "compose.yml")], {
      orchestration: { adapter: "compose", handle: { file: "other.yml", project: "x" } },
    });
    expect(initialRunForm(draft)).toEqual({ task: "", method: null, project: "" });
  });

  test("keeps a task detection already proposed", () => {
    expect(initialRunForm(draftOf([], { task: "inventory sql" })).task).toBe("inventory sql");
  });
});

describe("selectMethod", () => {
  test("choosing the proposed compose file brings its project name", () => {
    const form = { task: "t", method: "no-runtime", project: "" };
    expect(selectMethod(PROPOSED_COMPOSE, form, "compose:deploy/compose.yml")).toEqual({
      task: "t",
      method: "compose:deploy/compose.yml",
      project: "shop",
    });
  });

  test("moving off the proposed file clears its untouched project name", () => {
    const form = initialRunForm(PROPOSED_COMPOSE);
    expect(selectMethod(PROPOSED_COMPOSE, form, "no-runtime").project).toBe("");
  });

  test("keeps a project name the user typed", () => {
    const form = { task: "", method: "compose:docker-compose.yml", project: "mine" };
    const next = selectMethod(TWO_COMPOSE, form, "compose:deploy/compose.yml");
    expect(next.project).toBe("mine");
  });
});

describe("missingFields", () => {
  test("names everything on a blank form", () => {
    expect(missingFields({ task: "", method: null, project: "" })).toEqual([
      "a task",
      "how the studio runs this repo",
    ]);
  });

  test("treats a whitespace-only task as missing", () => {
    expect(missingFields({ task: "  ", method: "no-runtime", project: "" })).toEqual(["a task"]);
  });

  test("asks for the project name once a compose file is chosen", () => {
    const form = { task: "t", method: "compose:compose.yml", project: " " };
    expect(missingFields(form)).toEqual(["a compose project name"]);
  });

  test("needs no project name for no managed runtime", () => {
    expect(missingFields({ task: "t", method: "no-runtime", project: "" })).toEqual([]);
  });

  test("is empty when compose, task and project are set", () => {
    const form = { task: "t", method: "compose:compose.yml", project: "app" };
    expect(missingFields(form)).toEqual([]);
  });
});

describe("mergeRunForm", () => {
  const config = { id: "app", readiness: [] };

  test("adds a compose orchestration with a trimmed project and task", () => {
    const form = { task: " do it ", method: "compose:deploy/compose.yml", project: " shop " };
    expect(mergeRunForm(config, form)).toEqual({
      id: "app",
      readiness: [],
      task: "do it",
      orchestration: {
        adapter: "compose",
        handle: { file: "deploy/compose.yml", project: "shop" },
      },
    });
  });

  test("adds an empty-handle no-runtime orchestration", () => {
    const form = { task: "t", method: "no-runtime", project: "stale" };
    expect(mergeRunForm(config, form)).toMatchObject({
      orchestration: { adapter: "no-runtime", handle: {} },
    });
  });

  test("the form wins over task and orchestration typed into the JSON", () => {
    const typed = { ...config, task: "old", orchestration: { adapter: "compose", handle: {} } };
    const form = { task: "new", method: "no-runtime", project: "" };
    expect(mergeRunForm(typed, form)).toMatchObject({
      task: "new",
      orchestration: { adapter: "no-runtime", handle: {} },
    });
  });

  test("leaves orchestration alone while no method is chosen", () => {
    const merged = mergeRunForm(config, { task: "t", method: null, project: "" });
    expect(merged).not.toHaveProperty("orchestration");
  });

  test("does not change the config it was given", () => {
    mergeRunForm(config, { task: "t", method: "no-runtime", project: "" });
    expect(config).toEqual({ id: "app", readiness: [] });
  });
});
