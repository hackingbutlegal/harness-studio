import { defaultHandlers } from "@/lib/api/handlers";
import { handleJson } from "@/lib/api/http";

export const runtime = "nodejs";

/** Starts a job that asks Claude Code to propose one component's settings. */
export async function POST(req: Request): Promise<Response> {
  return handleJson(req, "run", (body, auth) => defaultHandlers.handleSettingsProposal(body, auth));
}
