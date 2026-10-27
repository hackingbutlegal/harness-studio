import { authorizeRequest, type AuthResult, type AuthTier } from "@/lib/safety/auth";

type TierFor = AuthTier | ((body: unknown) => AuthTier);
type Handle = (body: unknown, auth: AuthResult) => Promise<unknown>;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Runs one JSON API call: parse the body, authorize, delegate, serialize.
 *
 * Args:
 *   req: The incoming request.
 *   tierFor: The tier the call needs, or a function choosing it from the parsed body.
 *   handle: The handler. A returned `Response` is passed through; anything else is sent
 *     as JSON with status 200.
 *
 * Returns:
 *   400 `{ error }` for a non-JSON body or a thrown error, 401
 *   `{ refused: "unauthorized", reason }` when a write or run call is not authorized,
 *   otherwise the handler's result.
 */
export async function handleJson(req: Request, tierFor: TierFor, handle: Handle) {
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
    return Response.json({ error: errorMessage(error) }, { status: 400 });
  }
}
