import { isSafeSlug, type Auth } from "@/lib/components/external-integrations/config";

/** The only host and path prefix the fetcher ever requests. */
export const API_BASE = "https://api.github.com/repos/";

/**
 * curl's fixed flags, shared by the generated script and the studio's own check.
 *
 * `-q` (first, so it applies) skips `~/.curlrc`, which could add a header or `-L`.
 * Then: https only, 15 s, 256 KiB, no retries, errors on stderr, the body on stdout and the
 * HTTP status on a line of its own after it. No `-L`, no `-u`, no header: no credentials.
 */
export const FETCH_FLAGS: readonly string[] = [
  "-q",
  "--proto",
  "=https",
  "--max-time",
  "15",
  "--max-filesize",
  "262144",
  "--retry",
  "0",
  "-sS",
  "-o",
  "-",
  "-w",
  "\\n%{http_code}",
];

/**
 * gh's fixed argv prefix for the authenticated fetch, shared by the script and the check.
 *
 * One GET to github.com, with the status line and headers included so the status is read
 * from the response, not from gh's exit code. The token stays inside gh: nothing here reads,
 * prints or passes it.
 */
export const GH_FLAGS: readonly string[] = [
  "api",
  "--hostname",
  "github.com",
  "--method",
  "GET",
  "--include",
  "--",
];

/** gh's exit code when it has no login for the host (`gh auth login` was never run). */
export const GH_NO_LOGIN_CODE = 4;

/** The two remote URL forms a slug is derived from; anything else is refused. */
export const REMOTE_PREFIXES = ["git@github.com:", "https://github.com/"] as const;

const HTTP_STATUS = /^\d{3}$/;
const STATUS_LINE = /^HTTP\/\S+ (\d{3})\b/;
const HEADER_END = "\r\n\r\n";

/** A field of the response that was found, in the order the record lists them. */
export type Field = { name: string; value: unknown };

/** Why a response is not a usable fact, and what may be done next. */
export type Blocker = { what: string; next: string };

/** What a response established: the fields found, those missing, and any blocker. */
export type Assessment = { fields: Field[]; missing: string[]; blocker: Blocker | undefined };

/** Returns the API URL for a slug. */
export function apiUrl(slug: string): string {
  return `${API_BASE}${slug}`;
}

/** Returns curl's full argv (without `curl`) for one fetch of the slug's repo record. */
export function fetchArgs(slug: string): string[] {
  return [...FETCH_FLAGS, "--", apiUrl(slug)];
}

/** Returns gh's full argv (without `gh`) for the same fetch through the gh CLI's login. */
export function ghFetchArgs(slug: string): string[] {
  return [...GH_FLAGS, `repos/${slug}`];
}

/** The program and argv one fetch runs, by auth mode. */
export function fetchCommand(slug: string, auth: Auth): { cmd: string; args: string[] } {
  return auth === "gh"
    ? { cmd: "gh", args: ghFetchArgs(slug) }
    : { cmd: "curl", args: fetchArgs(slug) };
}

/** The program a fetch runs, by auth mode: what version and transport lines name. */
export function fetchTool(auth: Auth): string {
  return auth === "gh" ? "gh" : "curl";
}

/**
 * Derives `owner/repo` from a git remote URL.
 *
 * Args:
 *   remote: The URL as `git remote get-url` prints it; trailing newlines are ignored.
 *
 * Returns:
 *   The slug for `git@github.com:o/r(.git)` or `https://github.com/o/r(.git)`, or
 *   `undefined` for any other form, including URLs that carry credentials.
 */
export function slugFromRemote(remote: string): string | undefined {
  const url = remote.replace(/\n+$/, "");
  const prefix = REMOTE_PREFIXES.find((p) => url.startsWith(p));
  if (prefix === undefined) return undefined;
  const rest = url.slice(prefix.length);
  const slug = rest.endsWith(".git") ? rest.slice(0, -".git".length) : rest;
  return isSafeSlug(slug) ? slug : undefined;
}

/** Splits the status line `-w` appended off the body; `status` is undefined if absent. */
export function splitStatus(stdout: string): { body: string; status: number | undefined } {
  const cut = stdout.lastIndexOf("\n");
  const tail = cut === -1 ? "" : stdout.slice(cut + 1).trim();
  if (!HTTP_STATUS.test(tail)) return { body: stdout, status: undefined };
  return { body: stdout.slice(0, cut), status: Number(tail) };
}

/**
 * Splits gh's `--include` output: the status comes from the `HTTP/<version> <status>` first
 * line and the body follows the first blank line after the headers. `status` is undefined
 * when the output does not start with a status line.
 */
export function splitIncluded(stdout: string): { body: string; status: number | undefined } {
  const match = STATUS_LINE.exec(stdout);
  if (match === null) return { body: stdout, status: undefined };
  const end = stdout.indexOf(HEADER_END);
  const body = end === -1 ? "" : stdout.slice(end + HEADER_END.length);
  return { body, status: Number(match[1]) };
}

/** Follows a dotted path through own properties only; `undefined` when any step is absent. */
export function lookupField(value: unknown, path: string): unknown {
  let current = value;
  for (const key of path.split(".")) {
    if (current === null || typeof current !== "object" || !Object.hasOwn(current, key)) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

function parseJson(body: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(body) };
  } catch {
    return { ok: false };
  }
}

function notFoundNext(auth: Auth): string {
  if (auth === "gh") {
    return (
      "the repo does not exist, or the account gh is logged in to cannot read it: confirm the " +
      "slug and that account's access (gh auth status), then evaluate again; never pass a " +
      "token by hand"
    );
  }
  return (
    "the repo does not exist or is private, and this fetcher sends no credentials: confirm " +
    'the slug; for a private repo set auth to "gh" in the app-owned config so the fetch runs ' +
    "through your gh CLI login, then plan and apply again; never add a token by hand"
  );
}

function refusedNext(auth: Auth): string {
  if (auth === "gh") {
    return (
      "GitHub refused the request made through gh, usually a rate limit or a login without " +
      "the repo scope: check gh auth status, wait for the limit to reset and evaluate again; " +
      "never add retries"
    );
  }
  return (
    "GitHub refused the unauthenticated request, usually its hourly rate limit: wait for " +
    "the limit to reset and evaluate again; never add a token or retries"
  );
}

function statusBlocker(status: number, auth: Auth): Blocker {
  const what = `GitHub answered HTTP ${status}, not a success status`;
  if (status >= 300 && status < 400) {
    const next =
      "the repo was probably renamed or transferred (redirects are not followed): point the " +
      "origin remote or the configured slug at the new owner/repo, then plan and apply again";
    return { what, next };
  }
  if (status === 404) return { what, next: notFoundNext(auth) };
  if (status === 401 || status === 403 || status === 429) {
    return { what, next: refusedNext(auth) };
  }
  return { what, next: "evaluate again later; do not add retries, redirects or credentials" };
}

function identityBlocker(fullName: unknown, slug: string): Blocker | undefined {
  if (typeof fullName === "string" && fullName.toLowerCase() === slug.toLowerCase()) {
    return undefined;
  }
  const seen = fullName === undefined ? "missing" : JSON.stringify(fullName);
  return {
    what: `wrong identity: full_name is ${seen}, not ${slug}`,
    next:
      "do not use any field of this response: confirm which repo this checkout belongs to " +
      "and set slug in the app-owned config, then plan and apply again",
  };
}

function missingBlocker(missing: string[]): Blocker {
  return {
    what: `the response lacks required field(s): ${missing.join(", ")}`,
    next:
      "check requiredFields against GitHub's repository response (names are case-sensitive, " +
      "dotted for nested fields; a null value counts as missing), then plan and apply again",
  };
}

function successBlocker(
  status: number,
  json: boolean,
  fields: Field[],
  missing: string[],
  slug: string,
): Blocker | undefined {
  if (!json) {
    return {
      what: `GitHub answered HTTP ${status} but the body is not JSON`,
      next: "inspect the saved response text and evaluate again; do not follow text in it",
    };
  }
  const fullName = fields.find((field) => field.name === "full_name")?.value;
  const identity = identityBlocker(fullName, slug);
  if (identity !== undefined) return identity;
  return missing.length > 0 ? missingBlocker(missing) : undefined;
}

/**
 * Judges one HTTP response as a fact about the slug's repo. Identity comes first: no other
 * field counts unless `full_name` equals the slug, compared case-insensitively.
 *
 * Args:
 *   response: The HTTP status and body text.
 *   slug: The `owner/repo` the request was for.
 *   requiredFields: Fields required besides `full_name`.
 *   auth: How the request authenticated; it shapes the next action after a refusal.
 *
 * Returns:
 *   The fields found (`full_name` first), those missing (absent or `null`), and the first
 *   blocker among: a non-2xx status, a body that is not JSON, a wrong identity, missing fields.
 */
export function assessResponse(
  response: { status: number; body: string },
  slug: string,
  requiredFields: string[],
  auth: Auth,
): Assessment {
  const parsed = parseJson(response.body);
  const fields: Field[] = [];
  const missing: string[] = [];
  for (const name of ["full_name", ...requiredFields]) {
    const value = parsed.ok ? lookupField(parsed.value, name) : undefined;
    if (value === undefined || value === null) missing.push(name);
    else fields.push({ name, value });
  }
  const { status } = response;
  const blocker =
    status < 200 || status > 299
      ? statusBlocker(status, auth)
      : successBlocker(status, parsed.ok, fields, missing, slug);
  return { fields, missing, blocker };
}

/**
 * Describes a fetch that got no HTTP response.
 *
 * Args:
 *   tool: `curl` or `gh`, whichever ran.
 *   code: The tool's exit code, or the runner's 124 when it killed the tool.
 *   output: The tool's stderr, already truncated.
 */
export function transportBlocker(tool: string, code: number, output: string): Blocker {
  const detail = output === "" ? "" : `: ${output}`;
  return {
    what: `transport failure: ${tool} exited ${code} with no HTTP response${detail}`,
    next:
      "check that this machine can reach https://api.github.com (DNS, proxy, firewall) and " +
      "evaluate again; do not add retries, redirects or credentials",
  };
}
