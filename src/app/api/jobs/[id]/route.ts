import { z } from "zod";

import { parseBody } from "@/lib/api/errors";
import { handleJson } from "@/lib/api/http";
import { LAB_JOB_KINDS } from "@/lib/api/lab";
import { jobEventStream } from "@/lib/api/job-stream";
import { cancelJob, getJob } from "@/lib/jobs/job-runner";
import { authorizeRequest } from "@/lib/safety/auth";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

const cancelBody = z.object({ action: z.literal("cancel") });

function unknownJob(id: string): Response {
  return Response.json({ error: `unknown job id ${JSON.stringify(id)}` }, { status: 404 });
}

/** Streams the job as server-sent events: its snapshot first, then each event. */
export async function GET(req: Request, ctx: Ctx): Promise<Response> {
  const auth = authorizeRequest(req, "read");
  if (!auth.ok) {
    return Response.json({ refused: "unauthorized", reason: auth.reason }, { status: 401 });
  }
  const { id } = await ctx.params;
  const stream = jobEventStream(id);
  if (stream === undefined) return unknownJob(id);
  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
    },
  });
}

/**
 * Cancels a running job when the body is `{ action: "cancel" }`. Lab jobs are refused:
 * interrupting the adapter mid-start or mid-stop could leave containers without a record.
 */
export async function POST(req: Request, ctx: Ctx): Promise<Response> {
  const { id } = await ctx.params;
  return handleJson(req, "run", async (body) => {
    parseBody(cancelBody, body, "jobs");
    const job = getJob(id);
    if (job === undefined) return unknownJob(id);
    if (LAB_JOB_KINDS.includes(job.kind)) {
      return { refused: id, reason: "lab jobs cannot be interrupted; wait for the adapter" };
    }
    cancelJob(id);
    return { ok: true };
  });
}
