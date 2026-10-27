import { defaultHandlers } from "@/lib/api/handlers";
import { handleJson } from "@/lib/api/http";

export const runtime = "nodejs";

/** Starts, stops or reports the status of a target's lab runtime. */
export async function POST(req: Request): Promise<Response> {
  return handleJson(req, "run", (body, auth) => defaultHandlers.handleLab(body, auth));
}
