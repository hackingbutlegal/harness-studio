import { defaultDeps } from "@/lib/api/handlers";
import { handleRead } from "@/lib/api/http";
import { listTargets } from "@/lib/api/views";

export const runtime = "nodejs";

/** Lists every stored target. */
export async function GET(req: Request): Promise<Response> {
  return handleRead(req, () => listTargets(defaultDeps));
}
