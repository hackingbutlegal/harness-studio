import { defaultHandlers } from "@/lib/api/handlers";
import { handleJson } from "@/lib/api/http";
import type { AuthTier } from "@/lib/safety/auth";

export const runtime = "nodejs";

function isConfirm(body: unknown): boolean {
  return typeof body === "object" && body !== null && "confirm" in body;
}

function tierFor(body: unknown): AuthTier {
  return isConfirm(body) ? "write" : "read";
}

/** Detects a draft config (read tier), or stores a confirmed one when the body has `confirm`. */
export async function POST(req: Request): Promise<Response> {
  return handleJson(req, tierFor, (body, auth) =>
    isConfirm(body)
      ? defaultHandlers.handleConfirm(body, auth)
      : defaultHandlers.handleOnboard(body),
  );
}
