import { defaultDeps } from "@/lib/api/handlers";
import { handleRead } from "@/lib/api/http";
import { buildView } from "@/lib/build/view";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

/** Returns the Build page view: recommendations, schemas, saved settings and proposals. */
export async function GET(req: Request, ctx: Ctx): Promise<Response> {
  const { id } = await ctx.params;
  return handleRead(req, () => buildView(defaultDeps, id));
}
