import { defaultDeps } from "@/lib/api/handlers";
import { handleRead } from "@/lib/api/http";
import { workFile } from "@/lib/api/views";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

/** Returns one file under the target's `.work/`, named by the `path` query parameter. */
export async function GET(req: Request, ctx: Ctx): Promise<Response> {
  const { id } = await ctx.params;
  const path = new URL(req.url).searchParams.get("path") ?? "";
  return handleRead(req, () => workFile(defaultDeps, id, path));
}
