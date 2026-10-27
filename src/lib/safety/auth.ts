import { randomBytes, timingSafeEqual } from "node:crypto";

export type AuthTier = "read" | "write" | "run";
export type AuthResult = { ok: true } | { ok: false; reason: string };

const TOKEN_HEADER = "x-harness-token";
const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "localhost", "[::1]"]);
const LOOPBACK_HOST_SHAPE = /^(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?$/i;

const TOKEN_KEY = Symbol.for("harness-studio.session-token");

type GlobalWithToken = typeof globalThis & { [TOKEN_KEY]?: string };

/**
 * Returns the per-launch session token, generating it on first use.
 *
 * The token is 32 random bytes, hex encoded, and lives for the life of the process. It is
 * cached on `globalThis` because Next.js may evaluate this module once per route bundle,
 * and every bundle must see the token printed at startup.
 */
export function sessionToken(): string {
  const holder = globalThis as GlobalWithToken;
  holder[TOKEN_KEY] ??= randomBytes(32).toString("hex");
  return holder[TOKEN_KEY];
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

function rejection(kind: "host" | "origin", value: string): string {
  const hostname = hostnameOf(kind === "host" ? `http://${value}` : value);
  if (hostname === undefined || LOOPBACK_HOSTNAMES.has(hostname)) {
    return `${kind} not loopback (unparseable)`;
  }
  return `${kind} not loopback: ${hostname}`;
}

function checkHost(headers: Headers): string | undefined {
  const host = headers.get("host");
  if (host === null) {
    return "missing host header";
  }
  return LOOPBACK_HOST_SHAPE.test(host) ? undefined : rejection("host", host);
}

function checkOrigin(headers: Headers): string | undefined {
  const origin = headers.get("origin");
  if (origin === null) {
    return undefined;
  }
  const hostname = hostnameOf(origin);
  return hostname !== undefined && LOOPBACK_HOSTNAMES.has(hostname)
    ? undefined
    : rejection("origin", origin);
}

function checkReadHeaders(headers: Headers): string | undefined {
  const hostReason = headers.get("host") === null ? undefined : checkHost(headers);
  return hostReason ?? checkOrigin(headers);
}

/**
 * Decides whether a request may use an API route of the given tier.
 *
 * `read` needs no token but rejects a non-loopback `Host` or `Origin` when either is
 * present, which stops cross-site pages and DNS rebinding while plain `curl` still works.
 * `write` and `run` require the session token in the `x-harness-token` header, a loopback
 * `Host`, and, when present, a loopback `Origin`.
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
    const readReason = checkReadHeaders(req.headers);
    return readReason === undefined ? { ok: true } : { ok: false, reason: readReason };
  }
  const reason = checkToken(req.headers) ?? checkHost(req.headers) ?? checkOrigin(req.headers);
  return reason === undefined ? { ok: true } : { ok: false, reason };
}
