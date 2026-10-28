import { defaultHandlers } from "@/lib/api/handlers";
import { handleJson } from "@/lib/api/http";

export const runtime = "nodejs";

/** Applies a reviewed build plan by id, refusing the whole build if any base file changed. */
export async function POST(req: Request): Promise<Response> {
  return handleJson(req, "write", (body, auth) => defaultHandlers.handleBuildApply(body, auth));
}
