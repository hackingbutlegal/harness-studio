import { defaultDeps, removeTarget } from "@/lib/api/handlers";
import { handleJson, handleRead } from "@/lib/api/http";
import { targetView } from "@/lib/api/views";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

/** Returns one target's config, components, stored results and summary. Runs no processes. */
export async function GET(req: Request, ctx: Ctx): Promise<Response> {
  const { id } = await ctx.params;
  return handleRead(req, () => targetView(defaultDeps, id));
}

/**
 * Forgets a stored target: its app-store files are removed, the studio folder and the repo
 * stay. The body is `{}`; the JSON content type is what keeps a cross-site page from sending
 * the request.
 */
export async function DELETE(req: Request, ctx: Ctx): Promise<Response> {
  const { id } = await ctx.params;
  return handleJson(req, "write", () => removeTarget(defaultDeps, id));
}
