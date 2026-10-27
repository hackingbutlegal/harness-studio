import { BadRequestError } from "@/lib/api/errors";
import { authorizeRequest, type AuthResult, type AuthTier } from "@/lib/safety/auth";

type TierFor = AuthTier | ((body: unknown) => AuthTier);
type Handle = (body: unknown, auth: AuthResult) => Promise<unknown>;

const JSON_CONTENT_TYPE = /^application\/json\s*(;|$)/i;

function errorResponse(error: unknown): Response {
  if (error instanceof BadRequestError) {
    return Response.json({ error: error.message }, { status: 400 });
  }
  const message = error instanceof Error ? error.message : String(error);
  return Response.json({ error: message }, { status: 500 });
}

/**
 * Runs one JSON API call: check the content type, parse the body, authorize, delegate,
 * serialize.
 *
 * Requiring `application/json` means a cross-site page cannot send the body as a simple
 * request; the browser has to preflight it, and the preflight is never answered.
 *
 * Args:
 *   req: The incoming request.
 *   tierFor: The tier the call needs, or a function choosing it from the parsed body.
 *   handle: The handler. A returned `Response` is passed through; anything else is sent
 *     as JSON with status 200.
 *
 * Returns:
 *   415 when the content type is not JSON; 400 `{ error }` for a non-JSON body or a
 *   `BadRequestError`; 401 `{ refused: "unauthorized", reason }` when the call is not
 *   authorized; 500 `{ error }` for any other thrown error; otherwise the handler's result.
 */
export async function handleJson(req: Request, tierFor: TierFor, handle: Handle) {
  if (!JSON_CONTENT_TYPE.test(req.headers.get("content-type") ?? "")) {
    return Response.json({ error: "content-type must be application/json" }, { status: 415 });
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "request body must be valid JSON" }, { status: 400 });
  }
  const tier = typeof tierFor === "function" ? tierFor(body) : tierFor;
  const auth = authorizeRequest(req, tier);
  if (!auth.ok) {
    return Response.json({ refused: "unauthorized", reason: auth.reason }, { status: 401 });
  }
  try {
    const result = await handle(body, auth);
    return result instanceof Response ? result : Response.json(result);
  } catch (error) {
    return errorResponse(error);
  }
}
