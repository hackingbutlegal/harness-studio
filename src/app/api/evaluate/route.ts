import { defaultHandlers } from "@/lib/api/handlers";
import { handleJson } from "@/lib/api/http";

export const runtime = "nodejs";

/** Evaluates a component live against a target and records the evidence. */
export async function POST(req: Request): Promise<Response> {
  return handleJson(req, "run", (body, auth) => defaultHandlers.handleEvaluate(body, auth));
}
