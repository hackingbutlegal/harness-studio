import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  cancelJob,
  getJob,
  listJobs,
  startJob,
  subscribe,
  waitForJob,
  type Job,
  type JobEvent,
} from "@/lib/jobs/job-runner";

let tmp: string;

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "jobs-"));
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("waitFor timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function readPersisted(job: Job): Promise<Job> {
  return JSON.parse(await readFile(join(tmp, "jobs", `${job.id}.json`), "utf8")) as Job;
}

describe("startJob", () => {
  test("a job runs to done and persists its events", async () => {
    const job = startJob(tmp, "demo", async (emit) => {
      emit("step-1");
    });
    await waitFor(() => getJob(job.id)?.state === "done");
    await waitForJob(job.id);
    expect(getJob(job.id)?.events.map((e) => e.message)).toContain("step-1");
  });

  test("returns a running job immediately", async () => {
    const job = startJob(tmp, "demo", async () => {});
    expect(job.state).toBe("running");
    expect(job.kind).toBe("demo");
    await waitForJob(job.id);
  });

  test("waitForJob resolves with the final state and disk matches getJob", async () => {
    const job = startJob(tmp, "demo", async (emit) => {
      emit("a");
      emit("b");
    });
    const final = await waitForJob(job.id);
    expect(final.state).toBe("done");
    expect(final.endedAt).toBeDefined();
    expect(await readPersisted(job)).toEqual(getJob(job.id));
  });

  test("a rejecting fn yields error with the message and persists it", async () => {
    const job = startJob(tmp, "demo", async () => {
      throw new Error("boom");
    });
    const final = await waitForJob(job.id);
    expect(final.state).toBe("error");
    expect(final.error).toBe("boom");
    const persisted = await readPersisted(job);
    expect(persisted.state).toBe("error");
    expect(persisted.error).toBe("boom");
  });

  test("a non-Error rejection is recorded as a string", async () => {
    const job = startJob(tmp, "demo", () => Promise.reject("plain"));
    expect((await waitForJob(job.id)).error).toBe("plain");
  });

  test("a synchronously throwing fn yields error", async () => {
    const job = startJob(tmp, "demo", () => {
      throw new Error("sync");
    });
    const final = await waitForJob(job.id);
    expect(final.state).toBe("error");
    expect(final.error).toBe("sync");
  });

  test("an invalid kind throws naming the kind", () => {
    expect(() => startJob(tmp, "Bad Kind!", async () => {})).toThrow(/Bad Kind!/);
    expect(() => startJob(tmp, "", async () => {})).toThrow(/kind/);
  });

  test("100 quick emits persist every event as valid JSON", async () => {
    const job = startJob(tmp, "demo", async (emit) => {
      for (let i = 0; i < 100; i += 1) emit(`m${i}`);
    });
    await waitForJob(job.id);
    const persisted = await readPersisted(job);
    expect(persisted.events.map((e) => e.message)).toEqual(
      Array.from({ length: 100 }, (_, i) => `m${i}`),
    );
    expect(await readdir(join(tmp, "jobs"))).toEqual([`${job.id}.json`]);
  });

  test("emit after settle is ignored", async () => {
    let lateEmit: (m: string) => void = () => {};
    const job = startJob(tmp, "demo", async (emit) => {
      lateEmit = emit;
    });
    await waitForJob(job.id);
    const before = getJob(job.id)?.events.length;
    lateEmit("late");
    expect(getJob(job.id)?.events.length).toBe(before);
  });
});

describe("persistence failures", () => {
  test("a failing write is logged and waitForJob rejects naming the path", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    await writeFile(join(tmp, "jobs"), "not a directory");
    const job = startJob(tmp, "demo", async (emit) => {
      emit("hello");
    });
    const rejection = waitForJob(job.id);
    await expect(rejection).rejects.toThrow(/could not be saved/);
    await expect(rejection).rejects.toMatchObject({
      cause: { message: expect.stringContaining(join(tmp, "jobs", `${job.id}.json`)) },
    });
    expect(getJob(job.id)?.state).toBe("done");
    expect(errorLog).toHaveBeenCalled();
    errorLog.mockRestore();
  });

  test("an earlier write failure does not fail waitForJob when the final write succeeds", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    await writeFile(join(tmp, "jobs"), "not a directory");
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const job = startJob(tmp, "demo", async () => {
      await gate;
    });
    await waitFor(() => errorLog.mock.calls.length > 0);
    await rm(join(tmp, "jobs"));
    release();
    expect((await waitForJob(job.id)).state).toBe("done");
    expect((await readPersisted(job)).state).toBe("done");
    errorLog.mockRestore();
  });
});

describe("cancelJob", () => {
  test("aborts the signal and marks cancelled", async () => {
    const job = startJob(tmp, "demo", async (_emit, signal) => {
      await waitFor(() => signal.aborted);
    });
    cancelJob(job.id);
    await waitFor(() => getJob(job.id)?.state === "cancelled");
    await waitForJob(job.id);
    expect((await readPersisted(job)).state).toBe("cancelled");
  });

  test("marks cancelled even when fn rejects after abort", async () => {
    const job = startJob(tmp, "demo", async (_emit, signal) => {
      await waitFor(() => signal.aborted);
      throw new Error("aborted");
    });
    cancelJob(job.id);
    expect((await waitForJob(job.id)).state).toBe("cancelled");
  });

  test("marks cancelled even when fn ignores the signal and resolves", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const job = startJob(tmp, "demo", async () => {
      await gate;
    });
    cancelJob(job.id);
    release();
    expect((await waitForJob(job.id)).state).toBe("cancelled");
  });

  test("unknown id is a no-op", () => {
    expect(() => cancelJob("does-not-exist")).not.toThrow();
  });

  test("a settled job stays in its final state", async () => {
    const job = startJob(tmp, "demo", async () => {});
    await waitForJob(job.id);
    cancelJob(job.id);
    expect(getJob(job.id)?.state).toBe("done");
  });
});

describe("subscribe", () => {
  test("delivers later events and the final event, and unsubscribe stops delivery", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const job = startJob(tmp, "demo", async (emit) => {
      await gate;
      emit("first");
      emit("second");
    });
    const all: string[] = [];
    const dropped: string[] = [];
    subscribe(job.id, (e) => all.push(e.message));
    const unsubscribe = subscribe(job.id, (e) => dropped.push(e.message));
    unsubscribe();
    release();
    await waitForJob(job.id);
    expect(all).toEqual(["first", "second", "job done"]);
    expect(dropped).toEqual([]);
  });

  test("a throwing subscriber does not stop other subscribers", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const job = startJob(tmp, "demo", async (emit) => {
      await gate;
      emit("x");
    });
    const received: JobEvent[] = [];
    subscribe(job.id, () => {
      throw new Error("bad subscriber");
    });
    subscribe(job.id, (e) => received.push(e));
    release();
    await waitForJob(job.id);
    expect(received.map((e) => e.message)).toEqual(["x", "job done"]);
    errorLog.mockRestore();
  });

  test("subscribing to a settled job delivers the final event synchronously", async () => {
    const job = startJob(tmp, "demo", async () => {});
    await waitForJob(job.id);
    const messages: string[] = [];
    const unsubscribe = subscribe(job.id, (e) => messages.push(e.message));
    expect(messages).toEqual(["job done"]);
    expect(() => unsubscribe()).not.toThrow();
  });

  test("a throwing subscriber is removed after its first failure", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const job = startJob(tmp, "demo", async (emit) => {
      await gate;
      emit("x");
      emit("y");
    });
    let calls = 0;
    subscribe(job.id, () => {
      calls += 1;
      throw new Error("bad subscriber");
    });
    release();
    await waitForJob(job.id);
    expect(calls).toBe(1);
    expect(errorLog).toHaveBeenCalledTimes(1);
    errorLog.mockRestore();
  });

  test("subscribers are told when a job is cancelled", async () => {
    const job = startJob(tmp, "demo", async (_emit, signal) => {
      await waitFor(() => signal.aborted);
    });
    const messages: string[] = [];
    subscribe(job.id, (e) => messages.push(e.message));
    cancelJob(job.id);
    await waitForJob(job.id);
    expect(messages).toEqual(["job cancelled"]);
  });

  test("unknown id throws naming the id", () => {
    expect(() => subscribe("nope-id", () => {})).toThrow(/nope-id/);
  });
});

describe("getJob and listJobs", () => {
  test("getJob returns a copy that cannot mutate the registry", async () => {
    const job = startJob(tmp, "demo", async (emit) => {
      emit("one");
    });
    await waitForJob(job.id);
    const copy = getJob(job.id);
    copy?.events.push({ at: "x", message: "tampered" });
    if (copy) copy.state = "error";
    expect(getJob(job.id)?.state).toBe("done");
    expect(getJob(job.id)?.events.map((e) => e.message)).not.toContain("tampered");
  });

  test("getJob of an unknown id is undefined", () => {
    expect(getJob("missing")).toBeUndefined();
  });

  test("listJobs returns newest first", async () => {
    const first = startJob(tmp, "demo", async () => {});
    const second = startJob(tmp, "demo", async () => {});
    await Promise.all([waitForJob(first.id), waitForJob(second.id)]);
    const ids = listJobs().map((j) => j.id);
    expect(ids.indexOf(second.id)).toBeLessThan(ids.indexOf(first.id));
  });
});
