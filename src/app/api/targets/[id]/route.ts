import { defaultDeps } from "@/lib/api/handlers";
import { handleRead } from "@/lib/api/http";
import { targetView } from "@/lib/api/views";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

/** Returns one target's config, components, stored results and summary. Runs no processes. */
export async function GET(req: Request, ctx: Ctx): Promise<Response> {
  const { id } = await ctx.params;
  return handleRead(req, () => targetView(defaultDeps, id));
}
