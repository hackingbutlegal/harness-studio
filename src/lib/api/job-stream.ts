import { getJob, subscribe } from "@/lib/jobs/job-runner";

const encoder = new TextEncoder();

function sseData(value: unknown): Uint8Array {
  return encoder.encode(`data: ${JSON.stringify(value)}\n\n`);
}

/**
 * Streams a job as server-sent events.
 *
 * The first event is the job snapshot (a `Job`); each later event is a `JobEvent`. The
 * stream closes after the final `job <state>` event, immediately when the job has already
 * settled. Closing, whether by the stream itself or by a client disconnect, unsubscribes.
 *
 * Args:
 *   id: The job id.
 *
 * Returns:
 *   The event stream, or `undefined` when the job id is unknown.
 */
export function jobEventStream(id: string): ReadableStream<Uint8Array> | undefined {
  const snapshot = getJob(id);
  if (snapshot === undefined) return undefined;
  let unsubscribe = (): void => {};
  let closed = false;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(sseData(snapshot));
      unsubscribe = subscribe(id, (event) => {
        if (closed) return;
        controller.enqueue(sseData(event));
        if (getJob(id)?.state !== "running") {
          closed = true;
          unsubscribe();
          controller.close();
        }
      });
    },
    cancel() {
      closed = true;
      unsubscribe();
    },
  });
}
