import { defaultHandlers } from "@/lib/api/handlers";
import { handleJson } from "@/lib/api/http";

export const runtime = "nodejs";

/** Plans several components as one build and returns the merged plan with unified diffs. */
export async function POST(req: Request): Promise<Response> {
  return handleJson(req, "write", (body, auth) => defaultHandlers.handleBuildPlan(body, auth));
}
