import { randomBytes, timingSafeEqual } from "node:crypto";

export type AuthTier = "read" | "write" | "run";
export type AuthResult = { ok: true } | { ok: false; reason: string };

const TOKEN_HEADER = "x-harness-token";
const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "localhost", "[::1]"]);

let cachedToken: string | undefined;

/**
 * Returns the per-launch session token, generating it on first use.
 *
 * The token is 32 random bytes, hex encoded, and lives for the life of the process.
 */
export function sessionToken(): string {
  cachedToken ??= randomBytes(32).toString("hex");
  return cachedToken;
}

/** Returns the cached per-launch session token. */
export function getSessionToken(): string {
  return sessionToken();
}

function tokensMatch(presented: string, expected: string): boolean {
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function hostnameOf(value: string): string | undefined {
  try {
    return new URL(value).hostname;
  } catch {
    return undefined;
  }
}

function checkToken(headers: Headers): string | undefined {
  const presented = headers.get(TOKEN_HEADER);
  if (presented === null) {
    return `missing ${TOKEN_HEADER}`;
  }
  return tokensMatch(presented, sessionToken()) ? undefined : "token mismatch";
}

function checkHost(headers: Headers): string | undefined {
  const host = headers.get("host");
  if (host === null) {
    return "missing host header";
  }
  const hostname = hostnameOf(`http://${host}`);
  if (hostname === undefined || !LOOPBACK_HOSTNAMES.has(hostname)) {
    return `host not loopback: ${hostname ?? host}`;
  }
  return undefined;
}

function checkOrigin(headers: Headers): string | undefined {
  const origin = headers.get("origin");
  if (origin === null) {
    return undefined;
  }
  const hostname = hostnameOf(origin);
  if (hostname === undefined || !LOOPBACK_HOSTNAMES.has(hostname)) {
    return `origin not loopback: ${hostname ?? origin}`;
  }
  return undefined;
}

/**
 * Decides whether a request may use an API route of the given tier.
 *
 * `read` is always allowed. `write` and `run` require the session token in the
 * `x-harness-token` header, a loopback `Host`, and, when present, a loopback `Origin`.
 *
 * Args:
 *   req: Anything carrying the request headers.
 *   tier: The access tier the route needs.
 *
 * Returns:
 *   `{ ok: true }`, or `{ ok: false, reason }` naming the first failed check.
 *   The reason never contains the expected token.
 */
export function authorizeRequest(req: { headers: Headers }, tier: AuthTier): AuthResult {
  if (tier === "read") {
    return { ok: true };
  }
  const reason = checkToken(req.headers) ?? checkHost(req.headers) ?? checkOrigin(req.headers);
  return reason === undefined ? { ok: true } : { ok: false, reason };
}
