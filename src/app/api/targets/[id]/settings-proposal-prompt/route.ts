import { defaultDeps } from "@/lib/api/handlers";
import { handleRead } from "@/lib/api/http";
import { promptView } from "@/lib/settings-proposal/view";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

/** Returns the prompt to paste into Claude Code for the `component` query parameter. */
export async function GET(req: Request, ctx: Ctx): Promise<Response> {
  const { id } = await ctx.params;
  const component = new URL(req.url).searchParams.get("component") ?? "";
  return handleRead(req, () => promptView(defaultDeps, id, component));
}
