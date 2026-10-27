import { defaultDeps } from "@/lib/api/handlers";
import { handleJson } from "@/lib/api/http";
import { evaluateAll } from "@/lib/api/views";

export const runtime = "nodejs";

/** Evaluates every built component of a target and writes the dated evaluation report. */
export async function POST(req: Request): Promise<Response> {
  return handleJson(req, "run", (body) => evaluateAll(defaultDeps, body));
}
