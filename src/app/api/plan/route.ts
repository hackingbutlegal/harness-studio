import { defaultHandlers } from "@/lib/api/handlers";
import { handleJson } from "@/lib/api/http";

export const runtime = "nodejs";

/** Plans a component's changes for a target and returns them with unified diffs. */
export async function POST(req: Request): Promise<Response> {
  return handleJson(req, "write", (body, auth) => defaultHandlers.handlePlan(body, auth));
}
