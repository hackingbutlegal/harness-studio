import { z } from "zod";

import { handleJson } from "@/lib/api/http";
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

/** Cancels a running job when the body is `{ action: "cancel" }`. */
export async function POST(req: Request, ctx: Ctx): Promise<Response> {
  const { id } = await ctx.params;
  return handleJson(req, "run", async (body) => {
    const parsed = cancelBody.safeParse(body);
    if (!parsed.success) {
      throw new Error(`Invalid jobs request body: ${z.prettifyError(parsed.error)}`);
    }
    if (getJob(id) === undefined) return unknownJob(id);
    cancelJob(id);
    return { ok: true };
  });
}
