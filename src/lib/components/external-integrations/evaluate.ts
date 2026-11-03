import {
  FACT_FILES,
  FACT_JSON,
  missingParts,
} from "@/lib/components/external-integrations/generate";
import type { Auth } from "@/lib/components/external-integrations/config";
import {
  apiUrl,
  assessResponse,
  fetchCommand,
  fetchTool,
  GH_NO_LOGIN_CODE,
  slugFromRemote,
  splitIncluded,
  splitStatus,
  transportBlocker,
  type Blocker,
} from "@/lib/components/external-integrations/github";
import {
  factJson,
  factMarkdown,
  previousRecordLine,
  type FactInput,
} from "@/lib/components/external-integrations/record";
import { ghFactScript, SCRIPT_PATH } from "@/lib/components/external-integrations/script";
import {
  missingConfigMessage,
  NAME,
  readSettings,
  type Settings,
} from "@/lib/components/external-integrations/settings";
import type { EvalCtx } from "@/lib/components/types";
import { targetRevision } from "@/lib/evidence/git";
import { limitFrom } from "@/lib/evidence/limit";
import type { ResultRecord } from "@/lib/evidence/record";
import { sha256 } from "@/lib/generation/apply";

const MAX_OUTPUT_CHARS = 500;
const PROBE_TIMEOUT_MS = 10_000;
const FETCH_TIMEOUT_MS = 30_000;
const MS_PER_HOUR = 3_600_000;
const NOTHING_FETCHED = "nothing was fetched; no claim about GitHub is made";
const NOT_SAVED =
  "the response was fetched but not fully recorded, so no fact is claimed; fix that path " +
  "under .work/ (a symlink, a permission or a full disk) and evaluate again";

type Outcome = Omit<ResultRecord, "component" | "ranAt" | "targetRevision">;
type Resolved = { slug: string; derived: boolean };
type Refusal = { observed: string; reason: string };
type Fetch =
  | { kind: "transport"; blocker: Blocker }
  | { kind: "refusal"; refusal: Refusal }
  | { kind: "response"; status: number; body: string };
type Saved = { paths: string[]; failure: string | undefined };

function truncate(text: string): string {
  return text.slice(0, MAX_OUTPUT_CHARS);
}

function limitFor(settings: Settings): string {
  const request =
    settings.auth === "gh"
      ? "one GET to api.github.com through the gh CLI's login at run time"
      : "one unauthenticated GET to api.github.com at run time";
  return (
    `${request}: it shows only what GitHub returned then for this slug, not that the local ` +
    `checkout matches it, and the record is current for ${settings.staleAfterHours} h at most`
  );
}

async function finish(ctx: EvalCtx, outcome: Outcome): Promise<ResultRecord> {
  return {
    component: NAME,
    ...outcome,
    limit: limitFrom(ctx.cfg, outcome.limit),
    ranAt: ctx.now().toISOString(),
    targetRevision: await targetRevision(ctx.cfg.repoPath, ctx.run),
  };
}

function notEstablished(observed: string[], reason: string, limit: string): Outcome {
  return {
    state: "not-established",
    observed,
    interpreted: [reason],
    openQuestions: [],
    limit,
    evidencePaths: [],
    gap: reason,
  };
}

function drifted(onDisk: string | null, expected: string): Outcome {
  const disk = onDisk === null ? "absent" : `sha256 ${sha256(onDisk)}`;
  return {
    state: "failed",
    observed: [
      `${SCRIPT_PATH} on disk (${disk}) differs from what plan generates from the app-owned ` +
        `config now (sha256 ${sha256(expected)})`,
    ],
    interpreted: [
      "the script was edited, or the config changed after it was applied; it was not run and " +
        "no request was sent",
    ],
    openQuestions: ["was the script edited on purpose? if so, move the change into the config"],
    limit: "only the script's content was compared; nothing was fetched",
    evidencePaths: [],
    gap: `${SCRIPT_PATH} drifted from the generated content; regenerate and apply`,
  };
}

async function resolveSlug(ctx: EvalCtx, settings: Settings): Promise<Resolved | Refusal> {
  if (settings.slug !== undefined) return { slug: settings.slug, derived: false };
  const { repoPath } = ctx.cfg;
  const args = ["-C", repoPath, "-c", "core.fsmonitor=false", "remote", "get-url", "origin"];
  const result = await ctx.run("git", args, { cwd: repoPath, timeoutMs: PROBE_TIMEOUT_MS });
  if (result.code !== 0) {
    const output = truncate(result.stderr.trim());
    return {
      observed: `git remote get-url origin exited ${result.code}: ${output}`,
      reason:
        "no slug is configured and the repo has no readable origin remote; set slug in the " +
        "app-owned config or add a GitHub origin remote",
    };
  }
  const slug = slugFromRemote(result.stdout);
  if (slug === undefined) {
    return {
      observed:
        "the origin remote is not git@github.com:<owner>/<repo> or https://github.com/" +
        "<owner>/<repo> (its value is not recorded: remote URLs can carry credentials)",
      reason:
        "no slug is configured and the origin remote is not a GitHub URL in an accepted form; " +
        "set slug in the app-owned config",
    };
  }
  return { slug, derived: true };
}

async function toolVersion(ctx: EvalCtx, auth: Auth): Promise<{ line: string } | Refusal> {
  const tool = fetchTool(auth);
  const opts = { cwd: ctx.cfg.repoPath, timeoutMs: PROBE_TIMEOUT_MS };
  const result = await ctx.run(tool, ["--version"], opts);
  if (result.code !== 0) {
    const output = `${result.stderr}${result.stdout}`.trim();
    const fix =
      auth === "gh"
        ? 'install the GitHub CLI (gh) and run gh auth login, or set auth to "none" for a ' +
          "public repo"
        : "install curl";
    return {
      observed: `${tool} --version exited ${result.code}: ${truncate(output)}`,
      reason: `${tool} is not installed or does not run, so no fact can be fetched; ${fix}`,
    };
  }
  return { line: `${tool}: ${truncate(result.stdout.split("\n")[0] ?? "")}` };
}

function noLogin(output: string): Refusal {
  return {
    observed: `gh exited ${GH_NO_LOGIN_CODE} before any request: ${output}`,
    reason:
      "gh has no login for github.com, so no fact can be fetched; run gh auth login (the " +
      'studio never holds the token), or set auth to "none" for a public repo',
  };
}

/** Runs one fetch. With `gh`, the status comes from the included status line, not the exit code. */
async function fetchFact(ctx: EvalCtx, slug: string, auth: Auth): Promise<Fetch> {
  const opts = { cwd: ctx.cfg.repoPath, timeoutMs: FETCH_TIMEOUT_MS };
  const { cmd, args } = fetchCommand(slug, auth);
  const result = await ctx.run(cmd, args, opts);
  const { body, status } =
    auth === "gh" ? splitIncluded(result.stdout) : splitStatus(result.stdout);
  if (status !== undefined && status >= 100) return { kind: "response", status, body };
  const stderr = truncate(result.stderr.trim());
  if (auth === "gh" && result.code === GH_NO_LOGIN_CODE) {
    return { kind: "refusal", refusal: noLogin(stderr) };
  }
  if (result.code !== 0) {
    return { kind: "transport", blocker: transportBlocker(cmd, result.code, stderr) };
  }
  const output = truncate(`no HTTP status in ${cmd} output: ${result.stdout}`);
  return { kind: "transport", blocker: transportBlocker(cmd, 0, output) };
}

async function readPrevious(ctx: EvalCtx, settings: Settings, now: Date): Promise<string> {
  try {
    return previousRecordLine(await ctx.readFile(FACT_JSON), now, settings.staleAfterHours);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return `previous record at ${FACT_JSON} could not be read: ${truncate(message)}`;
  }
}

/** Writes the response and the record; stops at the first write that fails and names it. */
async function saveFact(ctx: EvalCtx, input: FactInput, body: string): Promise<Saved> {
  const files: [string, string][] = [
    [FACT_FILES.response, body],
    [FACT_FILES.json, factJson(input)],
    [FACT_FILES.markdown, factMarkdown(input)],
  ];
  const paths: string[] = [];
  for (const [rel, content] of files) {
    try {
      paths.push(await ctx.writeWorkFile(rel, content));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { paths, failure: `could not write .work/${rel}: ${truncate(message)}` };
    }
  }
  return { paths, failure: undefined };
}

function blockedOutcome(observed: string[], blocker: Blocker, limit: string): Outcome {
  return {
    state: "blocked",
    observed,
    interpreted: [
      `${blocker.what}; this is a preserved blocker, not a fact`,
      `Next permitted action: ${blocker.next}`,
    ],
    openQuestions: ["is the blocker transient (network, rate limit) or lasting (slug, access)?"],
    limit,
    evidencePaths: [],
    gap: blocker.what,
  };
}

function establishedOutcome(input: FactInput, resolved: Resolved, settings: Settings): Outcome {
  const until = new Date(Date.parse(input.retrievedAt) + settings.staleAfterHours * MS_PER_HOUR);
  const fullName = JSON.stringify(
    input.assessment.fields.find((f) => f.name === "full_name")?.value,
  );
  const openQuestions = [
    "does the local checkout match what GitHub reports (local HEAD and branch against the " +
      "fetched fields)?",
  ];
  if (resolved.derived) {
    openQuestions.push(
      "the slug came from the origin remote, which the repo itself controls; is it the repo " +
        "you mean? set slug in the app-owned config to pin it",
    );
  }
  return {
    state: "established",
    observed: [],
    interpreted: [
      `GitHub answered HTTP ${input.status} with full_name ${fullName} equal to the slug ` +
        `${resolved.slug} and every required field, so the record answers the question as ` +
        `of ${input.retrievedAt}`,
      `the record is current until ${until.toISOString()}; after that it is stale, not current`,
    ],
    openQuestions,
    limit: limitFor(settings),
    evidencePaths: [],
    gap: null,
  };
}

function fieldLines(input: FactInput): string[] {
  return input.fieldNames.map((name) => {
    const field = input.assessment.fields.find((f) => f.name === name);
    return `${name}: ${field === undefined ? "(missing)" : truncate(JSON.stringify(field.value))}`;
  });
}

async function fetchOutcome(
  ctx: EvalCtx,
  settings: Settings,
  resolved: Resolved,
  observed: string[],
): Promise<Outcome> {
  const url = apiUrl(resolved.slug);
  const retrievedAt = ctx.now().toISOString();
  const fetched = await fetchFact(ctx, resolved.slug, settings.auth);
  if (fetched.kind === "refusal") {
    observed.push(`GET ${url} at ${retrievedAt}: ${fetched.refusal.observed}`);
    return notEstablished(observed, fetched.refusal.reason, NOTHING_FETCHED);
  }
  if (fetched.kind === "transport") {
    observed.push(`GET ${url} at ${retrievedAt}: ${fetched.blocker.what}`);
    return blockedOutcome(observed, fetched.blocker, limitFor(settings));
  }
  const { auth } = settings;
  const assessment = assessResponse(fetched, resolved.slug, settings.requiredFields, auth);
  const fieldNames = ["full_name", ...settings.requiredFields];
  const { question } = settings;
  const input: FactInput = {
    question,
    url,
    status: fetched.status,
    retrievedAt,
    fieldNames,
    assessment,
  };
  observed.push(`GET ${url} at ${retrievedAt}: HTTP ${fetched.status}`, ...fieldLines(input));
  if (assessment.blocker !== undefined) {
    observed.push(`response body: ${truncate(fetched.body)}`);
  }
  const saved = await saveFact(ctx, input, fetched.body);
  if (saved.failure !== undefined) {
    observed.push(saved.failure);
    const outcome = notEstablished(observed, `${saved.failure}; ${NOT_SAVED}`, limitFor(settings));
    return { ...outcome, evidencePaths: saved.paths };
  }
  const outcome =
    assessment.blocker === undefined
      ? establishedOutcome(input, resolved, settings)
      : blockedOutcome(observed, assessment.blocker, limitFor(settings));
  return { ...outcome, observed, evidencePaths: saved.paths };
}

async function evaluateConfigured(ctx: EvalCtx, settings: Settings): Promise<Outcome> {
  const onDisk = await ctx.readFile(SCRIPT_PATH);
  const expected = ghFactScript(ctx.cfg.repoPath, settings);
  if (onDisk !== expected) return drifted(onDisk, expected);
  const resolved = await resolveSlug(ctx, settings);
  if ("reason" in resolved) {
    return notEstablished([resolved.observed], resolved.reason, NOTHING_FETCHED);
  }
  const source = resolved.derived ? "derived from the origin remote" : "set in the config";
  const slugLine = `slug: ${resolved.slug} (${source})`;
  const authLine = `auth: ${settings.auth === "gh" ? "the gh CLI's login" : "none"}`;
  const tool = await toolVersion(ctx, settings.auth);
  if ("reason" in tool) {
    return notEstablished([slugLine, authLine, tool.observed], tool.reason, NOTHING_FETCHED);
  }
  const previous = await readPrevious(ctx, settings, ctx.now());
  return fetchOutcome(ctx, settings, resolved, [slugLine, authLine, tool.line, previous]);
}

/**
 * Evaluates External Integrations live: one bounded GitHub fetch, unauthenticated or through
 * the gh CLI's login when the config says `auth: "gh"`.
 *
 * The studio runs curl or gh itself with the generated script's fixed flags, never the
 * script, and only after confirming the script on disk equals what plan generates now.
 *
 * Returns:
 *   `established` on HTTP 2xx with `full_name` equal to the slug and every required field;
 *   `blocked` on a transport failure, a non-2xx status, a non-JSON body, a wrong identity
 *   or a missing field; `failed` when the script drifted (it is not run); `not-established`
 *   when the component is not built or configured, no slug can be found, the fetch tool is
 *   missing, gh has no login, or a work file cannot be written.
 */
export async function evaluate(ctx: EvalCtx): Promise<ResultRecord> {
  const parts = await missingParts(ctx);
  if (parts.length > 0) {
    const message = `component not built: ${parts.join(", ")}; run Generate and apply first`;
    const observed = parts.map((part) => `missing: ${part}`);
    return finish(ctx, notEstablished(observed, message, NOTHING_FETCHED));
  }
  const settings = readSettings(ctx.cfg);
  if (settings === undefined) {
    const message = missingConfigMessage(ctx.cfg);
    return finish(
      ctx,
      notEstablished([`no components["${NAME}"] config`], message, NOTHING_FETCHED),
    );
  }
  return finish(ctx, await evaluateConfigured(ctx, settings));
}
