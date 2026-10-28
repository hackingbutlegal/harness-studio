import { defaultHandlers } from "@/lib/api/handlers";
import { handleJson } from "@/lib/api/http";

export const runtime = "nodejs";

/** Proposes, saves and writes every recommended component with Claude Code, as one job. */
export async function POST(req: Request): Promise<Response> {
  return handleJson(req, "run", (body, auth) => defaultHandlers.handleAutoBuild(body, auth));
}
