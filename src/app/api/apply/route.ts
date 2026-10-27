import { defaultHandlers } from "@/lib/api/handlers";
import { handleJson } from "@/lib/api/http";

export const runtime = "nodejs";

/** Applies a reviewed plan by id, refusing if any base file changed. */
export async function POST(req: Request): Promise<Response> {
  return handleJson(req, "write", (body, auth) => defaultHandlers.handleApply(body, auth));
}
