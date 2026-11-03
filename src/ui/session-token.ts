/** Reads and stores the per-launch token the server prints, for this browser tab only. */

const STORAGE_KEY = "harness-studio.token";
const TOKEN_PATTERN = /^[0-9a-f]{64}$/;

/**
 * Extracts the token from a URL fragment such as `#token=<64 hex>`.
 *
 * Returns:
 *   The token, or null when the fragment carries none or a malformed one.
 */
export function tokenFromHash(hash: string): string | null {
  const params = new URLSearchParams(hash.startsWith("#") ? hash.slice(1) : hash);
  const token = params.get("token");
  return token !== null && TOKEN_PATTERN.test(token) ? token : null;
}

/**
 * Extracts the component id from a fragment such as `#settings`, for scrolling to a row.
 *
 * Returns:
 *   The id, or null when the fragment is empty or is a `token=` link rather than an id.
 */
export function componentFromHash(hash: string): string | null {
  const id = hash.startsWith("#") ? hash.slice(1) : hash;
  return id === "" || id.startsWith("token=") ? null : id;
}

/** Returns true when `value` has the token's shape (64 lowercase hex characters). */
export function isTokenShaped(value: string): boolean {
  return TOKEN_PATTERN.test(value);
}

function storage(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function loadToken(): string | null {
  return storage()?.getItem(STORAGE_KEY) ?? null;
}

export function saveToken(token: string | null): void {
  const store = storage();
  if (store === null) return;
  if (token === null) store.removeItem(STORAGE_KEY);
  else store.setItem(STORAGE_KEY, token);
}
