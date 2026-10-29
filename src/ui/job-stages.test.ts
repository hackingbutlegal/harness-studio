import { describe, expect, test } from "vitest";

import type { JobEvent } from "@/lib/jobs/job-runner";
import { clock, elapsedSeconds, stagesOf } from "@/ui/job-stages";

const at = "2026-10-28T12:00:00.000Z";

function step(
  index: number,
  state: "proposing" | "saved" | "kept" | "left",
  extra: { detail?: string; costUsd?: number } = {},
): JobEvent {
  const names = ["local-validation", "hooks", "memory"];
  const titles = ["Local Validation", "Hooks", "Memory"];
  return {
    at,
    message: `${titles[index]}: ${state}`,
    meta: {
      kind: "step",
      component: names[index] ?? "",
      title: titles[index] ?? "",
      index,
      total: 3,
      state,
      ...extra,
    },
  };
}

describe("stagesOf", () => {
  test("is empty before any structured event", () => {
    const stages = stagesOf([{ at, message: "automated build with sonnet" }], "running");
    expect(stages).toEqual({
      steps: [],
      phase: null,
      phaseDetail: null,
      costUsd: null,
      written: null,
    });
  });

  test("fills every planned row from the first step and keeps later rows waiting", () => {
    const stages = stagesOf([step(0, "proposing")], "running");
    expect(stages.steps.map((s) => s.state)).toEqual(["proposing", "waiting", "waiting"]);
    expect(stages.steps[0]).toMatchObject({
      component: "local-validation",
      title: "Local Validation",
    });
  });

  test("follows each step to its outcome, with the reason and the spend so far", () => {
    const stages = stagesOf(
      [
        step(0, "proposing", { costUsd: 0 }),
        step(0, "saved", { costUsd: 0.12 }),
        step(1, "kept", { costUsd: 0.12 }),
        step(2, "proposing", { costUsd: 0.12 }),
        step(2, "left", { detail: "1 field(s) need attention: /threadsDir", costUsd: 0.2 }),
      ],
      "running",
    );
    expect(stages.steps.map((s) => s.state)).toEqual(["saved", "kept", "left"]);
    expect(stages.steps[2]?.detail).toBe("1 field(s) need attention: /threadsDir");
    expect(stages.costUsd).toBe(0.2);
  });

  test("tracks the latest phase, its detail and the files written", () => {
    const stages = stagesOf(
      [
        { at, message: "indexing", meta: { kind: "phase", phase: "indexing" } },
        step(0, "saved"),
        {
          at,
          message: "planning",
          meta: { kind: "phase", phase: "planning", detail: "2 change(s)" },
        },
        { at, message: "writing", meta: { kind: "phase", phase: "writing" } },
        { at, message: "wrote 2", meta: { kind: "phase", phase: "writing", written: 2 } },
        { at, message: "done", meta: { kind: "phase", phase: "done", costUsd: 0.3, written: 2 } },
      ],
      "done",
    );
    expect(stages.phase).toBe("done");
    expect(stages.written).toBe(2);
    expect(stages.costUsd).toBe(0.3);
  });

  test("marks unreached and interrupted steps not run once the job settled", () => {
    const stages = stagesOf([step(0, "saved"), step(1, "proposing")], "cancelled");
    expect(stages.steps.map((s) => s.state)).toEqual(["saved", "not-run", "not-run"]);
  });
});

describe("elapsedSeconds and clock", () => {
  test("measures to the end when known, else to now", () => {
    const start = "2026-10-28T12:00:00.000Z";
    expect(elapsedSeconds(start, "2026-10-28T12:01:30.000Z", 0)).toBe(90);
    expect(elapsedSeconds(start, undefined, new Date("2026-10-28T12:00:07.000Z").getTime())).toBe(
      7,
    );
    expect(elapsedSeconds("not a date", undefined, 0)).toBe(0);
  });

  test("formats minutes and zero-padded seconds", () => {
    expect(clock(7)).toBe("0:07");
    expect(clock(90)).toBe("1:30");
    expect(clock(725)).toBe("12:05");
  });
});
