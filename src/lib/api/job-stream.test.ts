import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { jobEventStream } from "@/lib/api/job-stream";
import { startJob, waitForJob, type JobFn } from "@/lib/jobs/job-runner";

let workDir: string;

beforeEach(async () => {
  workDir = await mkdtemp(join(tmpdir(), "job-stream-"));
});

afterEach(async () => {
  await rm(workDir, { recursive: true, force: true });
});

async function readEvents(stream: ReadableStream<Uint8Array>): Promise<unknown[]> {
  const text = await new Response(stream).text();
  return text
    .split("\n\n")
    .filter((chunk) => chunk !== "")
    .map((chunk) => {
      if (!chunk.startsWith("data: ")) throw new Error(`not an SSE data event: ${chunk}`);
      return JSON.parse(chunk.slice("data: ".length));
    });
}

function gatedJob(): { fn: JobFn; release: () => void } {
  let release = (): void => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const fn: JobFn = async (emit) => {
    await gate;
    emit("job done");
    emit("step two");
  };
  return { fn, release };
}

test("returns undefined for an unknown job", () => {
  expect(jobEventStream("no-such-job")).toBeUndefined();
});

test("sends the snapshot, then live events, and closes on the final event", async () => {
  const { fn, release } = gatedJob();
  const job = startJob(workDir, "test-stream", fn);
  const stream = jobEventStream(job.id);
  if (stream === undefined) throw new Error("expected a stream");
  const events = readEvents(stream);
  release();
  const received = await events;
  expect(received[0]).toMatchObject({ id: job.id, state: "running" });
  expect(received.slice(1).map((e) => (e as { message: string }).message)).toEqual([
    "job done",
    "step two",
    "job done",
  ]);
  await waitForJob(job.id);
});

test("closes right after the snapshot for a settled job", async () => {
  const job = startJob(workDir, "test-stream", async () => {});
  await waitForJob(job.id);
  const stream = jobEventStream(job.id);
  if (stream === undefined) throw new Error("expected a stream");
  const received = await readEvents(stream);
  expect(received).toHaveLength(2);
  expect(received[0]).toMatchObject({ id: job.id, state: "done" });
  expect(received[1]).toMatchObject({ message: "job done" });
});

test("a client cancel mid-job stops delivery without errors", async () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const { fn, release } = gatedJob();
    const job = startJob(workDir, "test-stream", fn);
    const stream = jobEventStream(job.id);
    if (stream === undefined) throw new Error("expected a stream");
    const reader = stream.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toContain(`"id":"${job.id}"`);
    await reader.cancel();
    release();
    expect((await waitForJob(job.id)).state).toBe("done");
    expect(errors).not.toHaveBeenCalled();
  } finally {
    errors.mockRestore();
  }
});
