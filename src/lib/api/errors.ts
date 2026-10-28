import { z } from "zod";

/** The request itself is wrong (body shape, unknown name); routes answer it with 400. */
export class BadRequestError extends Error {
  override name = "BadRequestError";
}

/** The named resource (a target id, a file) does not exist; routes answer it with 404. */
export class NotFoundError extends Error {
  override name = "NotFoundError";
}

/**
 * Validates a request body against a schema.
 *
 * Args:
 *   schema: The expected shape.
 *   body: The parsed JSON body.
 *   route: The route name, used in the error message.
 *
 * Returns:
 *   The validated body.
 *
 * Throws:
 *   BadRequestError naming the route and each failing field.
 */
export function parseBody<T>(schema: z.ZodType<T>, body: unknown, route: string): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new BadRequestError(`Invalid ${route} request body: ${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}
