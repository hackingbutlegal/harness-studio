import { defaultHandlers } from "@/lib/api/handlers";
import { handleJson } from "@/lib/api/http";

export const runtime = "nodejs";

/** Captures the preserved baseline, or compares a harnessed re-run against it, as a job. */
export async function POST(req: Request): Promise<Response> {
  return handleJson(req, "run", (body, auth) => defaultHandlers.handleBaseline(body, auth));
}
