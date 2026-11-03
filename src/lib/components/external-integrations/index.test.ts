import { describe, expect, test } from "vitest";

import { unavailableHost } from "@/lib/agent/fake-runner";
import type { Adapter } from "@/lib/adapters/types";
import { BadRequestError } from "@/lib/api/errors";
import { externalIntegrations } from "@/lib/components/external-integrations";
import type { ExternalIntegrationsConfig } from "@/lib/components/external-integrations/config";
import { fetchArgs, ghFetchArgs } from "@/lib/components/external-integrations/github";
import { getComponent } from "@/lib/components/registry";
import type { EvalCtx, GenCtx } from "@/lib/components/types";
import type { TargetConfig } from "@/lib/config/target-config";
import type { RunOptions, RunResult, Runner } from "@/lib/evidence/git";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const NOW = new Date("2026-10-27T12:00:00.000Z");
const QUESTION = "Which branch does GitHub treat as default, and when was it last pushed?";
const REPO = { full_name: "octo/hello", default_branch: "main", pushed_at: "2026-10-26T10:00:00Z" };
const SCRIPT = "scripts/gh-fact.sh";
const RECORD = ".work/integrations/github-repo.json";
const REV_PARSE = ["-C", "/repo", "-c", "core.fsmonitor=false", "rev-parse", "HEAD"];
const GET_URL = ["-C", "/repo", "-c", "core.fsmonitor=false", "remote", "get-url", "origin"];

function cfgWith(entry: ExternalIntegrationsConfig | undefined): TargetConfig {
  return {
    id: "demo",
    repoPath: "/repo",
    studioPath: "/repo_studio",
    usage: "run-from-studio",
    label: "Demo",
    task: "research the demo",
    agentInstructionFile: "CLAUDE.md",
    hooksFile: ".claude/settings.json",
    orchestration: { adapter: "no-runtime", handle: {} },
    readiness: [],
    commandAllowlist: [],
    containerEngine: "docker",
    ...(entry === undefined ? {} : { components: { "external-integrations": entry } }),
  };
}

const DERIVED = cfgWith({ question: QUESTION });
const PINNED = cfgWith({ question: QUESTION, slug: "octo/hello", staleAfterHours: 6 });
const THROUGH_GH = cfgWith({ question: QUESTION, slug: "octo/hello", auth: "gh" });

function genCtx(files: Record<string, string>, cfg: TargetConfig = DERIVED): GenCtx {
  return {
    cfg,
    readFile: async (p) => files[p] ?? null,
    readTarget: async (p) => files[p] ?? null,
  };
}

async function built(cfg: TargetConfig): Promise<Record<string, string>> {
  const plan = await externalIntegrations.plan(genCtx({ "CLAUDE.md": "# C\n" }, cfg));
  return Object.fromEntries(plan.changes.map((c) => [c.path, c.after]));
}

function changeFor(changes: { path: string; after: string }[], path: string): string {
  const change = changes.find((c) => c.path === path);
  if (change === undefined) throw new Error(`no change planned for ${path}`);
  return change.after;
}

function ok(stdout: string): RunResult {
  return { code: 0, stdout, stderr: "" };
}

function fail(code: number, stderr: string): RunResult {
  return { code, stdout: "", stderr };
}

function http(body: unknown, status = 200): RunResult {
  return ok(`${typeof body === "string" ? body : JSON.stringify(body)}\n${status}`);
}

/** What `gh api --include` returns: the status line, CRLF headers, the body; exit 1 off 2xx. */
function included(body: unknown, status = 200): RunResult {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  const stdout = `HTTP/2.0 ${status} X\nContent-Type: application/json\r\n\r\n${text}`;
  const code = status >= 200 && status < 300 ? 0 : 1;
  return { code, stdout, stderr: code === 0 ? "" : `gh: X (HTTP ${status})\n` };
}

type Scripted = {
  remote?: RunResult;
  curlVersion?: RunResult;
  ghVersion?: RunResult;
  fetch?: RunResult;
  revParse?: RunResult;
};
type Call = { cmd: string; args: string[]; opts: RunOptions | undefined };

function same(a: string[], b: string[]): boolean {
  return a.join("\0") === b.join("\0");
}

/** Answers git, curl and gh by exact argv; the fetch is any other curl or gh call. */
function fakeRunner(scripted: Scripted, calls: Call[]): Runner {
  const answers: [string, string[], RunResult][] = [
    ["git", REV_PARSE, scripted.revParse ?? ok(`${SHA}\n`)],
    ["git", GET_URL, scripted.remote ?? fail(2, "error: No such remote 'origin'")],
    ["curl", ["--version"], scripted.curlVersion ?? ok("curl 8.7.1 (aarch64-apple-darwin)\n")],
    ["gh", ["--version"], scripted.ghVersion ?? ok("gh version 2.103.3 (2026-10-26)\n")],
  ];
  const fetch = scripted.fetch ?? fail(7, "curl: (7) Failed to connect");
  return async (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    const answer = answers.find(([c, a]) => c === cmd && same(a, args));
    if (answer !== undefined) return answer[2];
    return cmd === "curl" || cmd === "gh" ? fetch : fail(127, `unexpected command ${cmd}`);
  };
}

const NO_ADAPTER: Adapter = {
  start: async () => {
    throw new Error("start must not be called");
  },
  stop: async () => undefined,
  status: async () => ({ running: false, detail: "n/a" }),
  readiness: async () => [],
};

type Harness = { ctx: EvalCtx; calls: Call[]; written: Record<string, string> };

function harness(
  cfg: TargetConfig,
  files: Record<string, string>,
  scripted: Scripted = {},
): Harness {
  const calls: Call[] = [];
  const written: Record<string, string> = {};
  const ctx: EvalCtx = {
    cfg,
    adapter: NO_ADAPTER,
    run: fakeRunner(scripted, calls),
    readFile: async (p) => files[p] ?? null,
    readTarget: async (p) => files[p] ?? null,
    writeWorkFile: async (rel, content) => {
      written[rel] = content;
      files[`.work/${rel}`] = content;
      return `/repo_studio/.work/${rel}`;
    },
    now: () => NOW,
    agent: unavailableHost(),
  };
  return { ctx, calls, written };
}

async function evaluateWith(
  cfg: TargetConfig,
  scripted: Scripted,
  extra = {},
): Promise<Harness & { r: Awaited<ReturnType<typeof externalIntegrations.evaluate>> }> {
  const h = harness(cfg, { ...(await built(cfg)), ...extra }, scripted);
  return { ...h, r: await externalIntegrations.evaluate(h.ctx) };
}

const GITHUB_ORIGIN = ok("git@github.com:octo/hello.git\n");

describe("externalIntegrations registration", () => {
  test("is registered under its name with its title and evidence file", () => {
    const component = getComponent("external-integrations");
    expect(component).toBe(externalIntegrations);
    expect(component.title).toBe("External Integrations");
    expect(component.dependsOn).toEqual([]);
    expect(component.evidenceFile).toBe(".work/evidence/external-integrations.md");
    expect(component.describe()).toMatch(/blocked, not as a pass/);
  });
});

describe("externalIntegrations.plan", () => {
  test("refuses a config without the component entry, showing an example", async () => {
    const plan = externalIntegrations.plan(genCtx({}, cfgWith(undefined)));
    await expect(plan).rejects.toBeInstanceOf(BadRequestError);
    await expect(plan).rejects.toThrow(
      /target "demo" has no components\["external-integrations"\] config.*"question":/,
    );
  });

  test("proposes the instruction file and the fetcher script", async () => {
    const plan = await externalIntegrations.plan(genCtx({}));
    expect(plan.changes.map((c) => c.path)).toEqual(["CLAUDE.md", SCRIPT]);
    expect(plan.changes.every((c) => c.before === null)).toBe(true);
  });

  test("re-planning on the applied contents is a no-op with a stable id", async () => {
    const files = await built(DERIVED);
    const again = await externalIntegrations.plan(genCtx(files));
    for (const change of again.changes) expect(change.before).toBe(change.after);
    const twice = await externalIntegrations.plan(genCtx(files));
    expect(twice.id).toBe(again.id);
  });

  test("merges the marker block after the existing instruction content", async () => {
    const files = await built(DERIVED);
    expect(files["CLAUDE.md"]?.startsWith("# C\n")).toBe(true);
    expect(files["CLAUDE.md"]).toContain("<!-- harness-studio:external-integrations -->");
  });

  test("the block states the question, identity, staleness and credential rules", async () => {
    const body = changeFor(
      (await externalIntegrations.plan(genCtx({}, PINNED))).changes,
      "CLAUDE.md",
    );
    expect(body).toContain(`- question: ${QUESTION}`);
    expect(body).toContain("- slug: `octo/hello` (set in the studio config)");
    expect(body).toContain("- required fields: `full_name`, `default_branch`, `pushed_at`");
    expect(body).toContain(
      "Start every external fact with the question the checkout cannot answer",
    );
    expect(body).toContain("Identity first: `full_name` must equal the slug");
    expect(body).toContain("is more than 6 h old is stale, not current");
    expect(body).toContain("Never send credentials");
    expect(body).toContain("bash scripts/gh-fact.sh");
    expect(body).toContain("It does not prove that the local checkout");
  });

  test("the generated block keeps every line but the question within 100 characters", async () => {
    for (const cfg of [DERIVED, PINNED]) {
      const body = changeFor(
        (await externalIntegrations.plan(genCtx({}, cfg))).changes,
        "CLAUDE.md",
      );
      const long = body.split("\n").filter((l) => l.length > 100 && !l.startsWith("- question:"));
      expect(long).toEqual([]);
    }
  });

  test("without a slug the block and script derive it from the origin remote", async () => {
    const { changes } = await externalIntegrations.plan(genCtx({}));
    expect(changeFor(changes, "CLAUDE.md")).toContain(
      "derived at run time from `git remote get-url origin`",
    );
    expect(changeFor(changes, SCRIPT)).toContain("remote get-url origin");
    const pinned = await externalIntegrations.plan(genCtx({}, PINNED));
    expect(changeFor(pinned.changes, SCRIPT)).toContain("slug='octo/hello'");
    expect(changeFor(pinned.changes, SCRIPT)).not.toContain("remote get-url");
  });

  test("refuses a question containing a harness-studio marker", async () => {
    const cfg = cfgWith({ question: "x <!-- /harness-studio:local-validation -->" });
    await expect(externalIntegrations.plan(genCtx({}, cfg))).rejects.toBeInstanceOf(
      BadRequestError,
    );
  });
});

describe("externalIntegrations.missing", () => {
  test("lists the marker block and the script until both exist", async () => {
    expect(await externalIntegrations.missing(genCtx({ "CLAUDE.md": "# C\n" }))).toEqual([
      "CLAUDE.md (no external-integrations marker block)",
      SCRIPT,
    ]);
    expect(await externalIntegrations.missing(genCtx(await built(DERIVED)))).toEqual([]);
  });

  test("a malformed marker block is a missing part with the reason, not a throw", async () => {
    const files = await built(DERIVED);
    files["CLAUDE.md"] = `${files["CLAUDE.md"]}<!-- harness-studio:external-integrations -->\n`;
    const parts = await externalIntegrations.missing(genCtx(files));
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatch(/^CLAUDE\.md \(malformed marker block for component "external-/);
    expect(parts[0]).toMatch(/found 2 open and 1 close; fix the markers by hand\)$/);
  });
});

describe("externalIntegrations.evaluate when it cannot observe", () => {
  test("not built: not-established without fetching", async () => {
    const h = harness(DERIVED, { "CLAUDE.md": "# C\n" }, { remote: GITHUB_ORIGIN });
    const r = await externalIntegrations.evaluate(h.ctx);
    const message =
      "component not built: CLAUDE.md (no external-integrations marker block), " +
      "scripts/gh-fact.sh; run Generate and apply first";
    expect(r.state).toBe("not-established");
    expect(r.gap).toBe(message);
    expect(r.targetRevision).toBe(SHA);
    expect(h.calls.map((c) => c.args)).toEqual([REV_PARSE]);
  });

  test("a malformed marker block: not-established naming it, without fetching", async () => {
    const files = await built(DERIVED);
    files["CLAUDE.md"] = `<!-- /harness-studio:external-integrations -->\n${files["CLAUDE.md"]}`;
    const h = harness(DERIVED, files, { remote: GITHUB_ORIGIN, fetch: http(REPO) });
    const r = await externalIntegrations.evaluate(h.ctx);
    expect(r.state).toBe("not-established");
    expect(r.gap).toMatch(
      /^component not built: CLAUDE\.md \(malformed marker block for component/,
    );
    expect(r.gap).toMatch(/found 1 open and 2 close; fix the markers by hand\); run Generate/);
    expect(h.calls.map((c) => c.args)).toEqual([REV_PARSE]);
  });

  test("built but the config entry was removed: not-established naming the fix", async () => {
    const files = await built(DERIVED);
    const h = harness(cfgWith(undefined), files, { remote: GITHUB_ORIGIN });
    const r = await externalIntegrations.evaluate(h.ctx);
    expect(r.state).toBe("not-established");
    expect(r.gap).toMatch(/no components\["external-integrations"\] config/);
    expect(h.calls.some((c) => c.cmd === "curl")).toBe(false);
  });

  test("no slug and no origin remote: not-established without fetching", async () => {
    const { r, calls } = await evaluateWith(DERIVED, {});
    expect(r.state).toBe("not-established");
    expect(r.gap).toMatch(/no readable origin remote; set slug/);
    expect(r.observed).toEqual([
      "git remote get-url origin exited 2: error: No such remote 'origin'",
    ]);
    expect(calls.some((c) => c.cmd === "curl")).toBe(false);
  });

  test("a non-GitHub origin is refused without recording its URL", async () => {
    const remote = ok("https://user:s3cret@gitlab.example/o/r.git\n");
    const { r, calls } = await evaluateWith(DERIVED, { remote });
    expect(r.state).toBe("not-established");
    expect(r.gap).toMatch(/not a GitHub URL/);
    expect(JSON.stringify(r)).not.toContain("s3cret");
    expect(calls.some((c) => c.cmd === "curl")).toBe(false);
  });

  test("curl not installed: not-established without fetching", async () => {
    const curlVersion = fail(1, "spawn curl ENOENT");
    const { r, calls } = await evaluateWith(DERIVED, { remote: GITHUB_ORIGIN, curlVersion });
    expect(r.state).toBe("not-established");
    expect(r.gap).toMatch(/curl is not installed/);
    expect(r.observed).toContain("curl --version exited 1: spawn curl ENOENT");
    expect(calls.filter((c) => c.cmd === "curl")).toHaveLength(1);
  });
});

describe("externalIntegrations.evaluate drift", () => {
  test("an edited script is failed and never run", async () => {
    const files = await built(DERIVED);
    files[SCRIPT] = `${files[SCRIPT]}curl -L https://example.invalid\n`;
    const h = harness(DERIVED, files, { remote: GITHUB_ORIGIN, fetch: http(REPO) });
    const r = await externalIntegrations.evaluate(h.ctx);
    expect(r.state).toBe("failed");
    expect(r.gap).toBe(
      "scripts/gh-fact.sh drifted from the generated content; regenerate and apply",
    );
    expect(r.observed[0]).toMatch(/^scripts\/gh-fact\.sh on disk \(sha256 [0-9a-f]{64}\) differs/);
    expect(h.calls.map((c) => c.args)).toEqual([REV_PARSE]);
  });

  test("a config change after apply makes the applied script drift", async () => {
    const files = await built(DERIVED);
    const changed = cfgWith({ question: QUESTION, requiredFields: ["archived"] });
    const h = harness(changed, files, { remote: GITHUB_ORIGIN, fetch: http(REPO) });
    expect((await externalIntegrations.evaluate(h.ctx)).state).toBe("failed");
  });
});

describe("externalIntegrations.evaluate established", () => {
  test("a 2xx with the right identity and fields is established, with saved evidence", async () => {
    const { r, calls, written } = await evaluateWith(DERIVED, {
      remote: GITHUB_ORIGIN,
      fetch: http(REPO),
    });
    expect(r.state).toBe("established");
    expect(r.gap).toBeNull();
    expect(r.observed).toEqual([
      "slug: octo/hello (derived from the origin remote)",
      "auth: none",
      "curl: curl 8.7.1 (aarch64-apple-darwin)",
      `no previous record at ${RECORD}`,
      "GET https://api.github.com/repos/octo/hello at 2026-10-27T12:00:00.000Z: HTTP 200",
      'full_name: "octo/hello"',
      'default_branch: "main"',
      'pushed_at: "2026-10-26T10:00:00Z"',
    ]);
    expect(r.interpreted[1]).toBe(
      "the record is current until 2026-10-28T12:00:00.000Z; after that it is stale, not current",
    );
    expect(r.openQuestions.join(" ")).toMatch(/origin remote, which the repo itself controls/);
    expect(r.evidencePaths).toEqual([
      "/repo_studio/.work/integrations/github-repo.response.txt",
      "/repo_studio/.work/integrations/github-repo.json",
      "/repo_studio/.work/integrations/github-repo.md",
    ]);
    const fetch = calls.find((c) => c.cmd === "curl" && c.args[0] === "-q");
    expect(fetch?.args).toEqual(fetchArgs("octo/hello"));
    expect(fetch?.opts).toEqual({ cwd: "/repo", timeoutMs: 30_000 });
    expect(r.limit).toMatch(
      /\. Proved from \/repo_studio with the repo added; start Claude Code there to get the same behaviour\.$/,
    );
    expect(Object.keys(written).every((rel) => !rel.startsWith("/"))).toBe(true);
    expect(JSON.parse(written["integrations/github-repo.json"] ?? "")).toEqual({
      question: QUESTION,
      source_url: "https://api.github.com/repos/octo/hello",
      http_status: 200,
      retrieved_at: "2026-10-27T12:00:00.000Z",
      fields: REPO,
      missing_fields: [],
      blocker: null,
    });
    expect(written["integrations/github-repo.md"]?.split("\n")[0]).toBe(`Question: ${QUESTION}`);
    expect(written["integrations/github-repo.response.txt"]).toBe(JSON.stringify(REPO));
  });

  test("a configured slug skips git and compares identity case-insensitively", async () => {
    const fetch = http({ ...REPO, full_name: "Octo/Hello" });
    const { r, calls } = await evaluateWith(PINNED, { fetch });
    expect(r.state).toBe("established");
    expect(r.observed).toContain('full_name: "Octo/Hello"');
    expect(r.observed[0]).toBe("slug: octo/hello (set in the config)");
    expect(calls.some((c) => same(c.args, GET_URL))).toBe(false);
    expect(r.openQuestions.join(" ")).not.toMatch(/origin remote/);
  });
});

describe("externalIntegrations.evaluate through gh", () => {
  test("the plan puts gh api in the script and the gh credential rule in the block", async () => {
    const { changes } = await externalIntegrations.plan(genCtx({}, THROUGH_GH));
    const script = changeFor(changes, SCRIPT);
    expect(script).toContain(
      'gh api --hostname github.com --method GET --include -- "repos/$slug"',
    );
    expect(script).not.toMatch(/^[^#].*\bcurl\b/m);
    const body = changeFor(changes, "CLAUDE.md");
    expect(body).toContain("Credentials stay inside gh");
    expect(body).toContain("The studio runs the same gh request itself");
    expect(body).not.toContain("Never send credentials");
    const long = body.split("\n").filter((l) => l.length > 100 && !l.startsWith("- question:"));
    expect(long).toEqual([]);
  });

  test("a 2xx through gh is established, fetched with gh's argv and never curl", async () => {
    const { r, calls, written } = await evaluateWith(THROUGH_GH, { fetch: included(REPO) });
    expect(r.state).toBe("established");
    expect(r.observed.slice(0, 3)).toEqual([
      "slug: octo/hello (set in the config)",
      "auth: the gh CLI's login",
      "gh: gh version 2.103.3 (2026-10-26)",
    ]);
    expect(r.observed).toContain(
      "GET https://api.github.com/repos/octo/hello at 2026-10-27T12:00:00.000Z: HTTP 200",
    );
    expect(r.limit).toMatch(/^one GET to api\.github\.com through the gh CLI's login/);
    expect(calls.some((c) => c.cmd === "curl")).toBe(false);
    const fetch = calls.find((c) => c.cmd === "gh" && c.args[0] === "api");
    expect(fetch?.args).toEqual(ghFetchArgs("octo/hello"));
    expect(fetch?.opts).toEqual({ cwd: "/repo", timeoutMs: 30_000 });
    expect(written["integrations/github-repo.response.txt"]).toBe(JSON.stringify(REPO));
  });

  test("a 404 through gh (exit 1) is blocked by the included status, naming the login", async () => {
    const fetch = included({ message: "Not Found" }, 404);
    const { r, written } = await evaluateWith(THROUGH_GH, { fetch });
    expect(r.state).toBe("blocked");
    expect(r.gap).toBe("GitHub answered HTTP 404, not a success status");
    expect(r.interpreted[1]).toMatch(/account gh is logged in to cannot read it/);
    expect(JSON.parse(written["integrations/github-repo.json"] ?? "").http_status).toBe(404);
  });

  test("no gh login (exit 4) is not-established, with nothing fetched or written", async () => {
    const fetch = fail(4, "To get started with GitHub CLI, please run:  gh auth login\n");
    const { r, written } = await evaluateWith(THROUGH_GH, { fetch });
    expect(r.state).toBe("not-established");
    expect(r.gap).toMatch(/^gh has no login for github\.com.*run gh auth login/);
    expect(r.observed).toContain(
      "GET https://api.github.com/repos/octo/hello at 2026-10-27T12:00:00.000Z: gh exited 4 " +
        "before any request: To get started with GitHub CLI, please run:  gh auth login",
    );
    expect(r.limit).toMatch(/^nothing was fetched/);
    expect(written).toEqual({});
  });

  test("gh output without a status line is a transport failure naming gh", async () => {
    const fetch = fail(1, "error connecting to api.github.com\n");
    const { r } = await evaluateWith(THROUGH_GH, { fetch });
    expect(r.state).toBe("blocked");
    expect(r.gap).toBe(
      "transport failure: gh exited 1 with no HTTP response: error connecting to api.github.com",
    );
  });

  test("gh not installed: not-established without fetching", async () => {
    const ghVersion = fail(1, "spawn gh ENOENT");
    const { r, calls } = await evaluateWith(THROUGH_GH, { ghVersion });
    expect(r.state).toBe("not-established");
    expect(r.gap).toMatch(
      /^gh is not installed.*install the GitHub CLI \(gh\) and run gh auth login/,
    );
    expect(r.observed).toContain("gh --version exited 1: spawn gh ENOENT");
    expect(calls.filter((c) => c.cmd === "gh")).toHaveLength(1);
  });
});

describe("externalIntegrations.evaluate blocked", () => {
  test("a transport failure is blocked with curl's output and writes no record", async () => {
    const fetch = fail(28, "curl: (28) Operation timed out after 15000 milliseconds\n");
    const { r, written } = await evaluateWith(PINNED, { fetch });
    expect(r.state).toBe("blocked");
    expect(r.gap).toBe(
      "transport failure: curl exited 28 with no HTTP response: " +
        "curl: (28) Operation timed out after 15000 milliseconds",
    );
    expect(r.interpreted[1]).toMatch(/^Next permitted action: check that this machine can reach/);
    expect(r.evidencePaths).toEqual([]);
    expect(written).toEqual({});
  });

  test("curl output without a status line is a transport failure", async () => {
    const { r } = await evaluateWith(PINNED, { fetch: ok("garbage") });
    expect(r.state).toBe("blocked");
    expect(r.gap).toMatch(/no HTTP status in curl output: garbage/);
  });

  test("a 404 is blocked, the body is observed and the record is saved", async () => {
    const fetch = http({ message: "Not Found" }, 404);
    const { r, written } = await evaluateWith(PINNED, { fetch });
    expect(r.state).toBe("blocked");
    expect(r.gap).toBe("GitHub answered HTTP 404, not a success status");
    expect(r.observed).toContain('response body: {"message":"Not Found"}');
    expect(r.interpreted[1]).toMatch(/private.*set auth to "gh".*never add a token by hand/);
    const record = JSON.parse(written["integrations/github-repo.json"] ?? "");
    expect(record.http_status).toBe(404);
    expect(record.blocker).toBe("GitHub answered HTTP 404, not a success status");
    expect(r.evidencePaths).toHaveLength(3);
  });

  test("a wrong identity is blocked and records the observed full_name", async () => {
    const { r } = await evaluateWith(PINNED, { fetch: http({ ...REPO, full_name: "evil/hello" }) });
    expect(r.state).toBe("blocked");
    expect(r.gap).toBe('wrong identity: full_name is "evil/hello", not octo/hello');
    expect(r.observed).toContain('full_name: "evil/hello"');
  });

  test("a missing required field is blocked and named", async () => {
    const { r, written } = await evaluateWith(PINNED, { fetch: http({ full_name: "octo/hello" }) });
    expect(r.state).toBe("blocked");
    expect(r.gap).toBe("the response lacks required field(s): default_branch, pushed_at");
    expect(r.observed).toContain("pushed_at: (missing)");
    expect(written["integrations/github-repo.md"]).toContain("- pushed_at: (missing)");
  });

  test("a required field that is null is blocked as missing", async () => {
    const fetch = http({ ...REPO, pushed_at: null });
    const { r, written } = await evaluateWith(PINNED, { fetch });
    expect(r.state).toBe("blocked");
    expect(r.gap).toBe("the response lacks required field(s): pushed_at");
    expect(r.observed).toContain("pushed_at: (missing)");
    expect(JSON.parse(written["integrations/github-repo.json"] ?? "").missing_fields).toEqual([
      "pushed_at",
    ]);
  });

  test("a 2xx body that is not JSON is blocked", async () => {
    const { r } = await evaluateWith(PINNED, { fetch: http("<html>rate limited</html>") });
    expect(r.state).toBe("blocked");
    expect(r.gap).toBe("GitHub answered HTTP 200 but the body is not JSON");
  });

  test("a long body is truncated to 500 characters in the record", async () => {
    const { r } = await evaluateWith(PINNED, { fetch: http("x".repeat(900), 500) });
    expect(r.observed).toContain(`response body: ${"x".repeat(500)}`);
  });
});

describe("externalIntegrations.evaluate previous record", () => {
  async function previousLine(content: string): Promise<string | undefined> {
    const { r } = await evaluateWith(PINNED, { fetch: http(REPO) }, { [RECORD]: content });
    return r.observed[3];
  }

  test("a record older than staleAfterHours is marked stale, not current", async () => {
    const line = await previousLine(JSON.stringify({ retrieved_at: "2026-10-27T02:00:00.000Z" }));
    expect(line).toBe(
      `previous record at ${RECORD}: retrieved_at 2026-10-27T02:00:00.000Z, 10.0 h old: ` +
        "stale, not current (older than 6 h)",
    );
  });

  test("a recent record is reported with its age", async () => {
    const line = await previousLine(JSON.stringify({ retrieved_at: "2026-10-27T10:30:00Z" }));
    expect(line).toBe(
      `previous record at ${RECORD}: retrieved_at 2026-10-27T10:30:00.000Z, 1.5 h old: within 6 h`,
    );
  });

  test("an unreadable or future record has an unknown age", async () => {
    expect(await previousLine("not json")).toMatch(/no readable retrieved_at; its age is unknown/);
    expect(await previousLine(JSON.stringify({ retrieved_at: 5 }))).toMatch(/age is unknown/);
    expect(await previousLine(JSON.stringify({ retrieved_at: "2027-01-01T00:00:00Z" }))).toMatch(
      /is later than now; its age is unknown/,
    );
  });

  test("a previous record that cannot be read is reported, not fatal", async () => {
    const h = harness(PINNED, await built(PINNED), { fetch: http(REPO) });
    const read = h.ctx.readFile;
    h.ctx.readFile = async (p) => {
      if (p === RECORD) throw new Error("it resolves outside the repo through a symlink");
      return read(p);
    };
    const r = await externalIntegrations.evaluate(h.ctx);
    expect(r.state).toBe("established");
    expect(r.observed[3]).toMatch(/could not be read: it resolves outside the repo/);
  });

  test("the fresh fetch decides the state even with a stale previous record", async () => {
    const stale = JSON.stringify({ retrieved_at: "2026-10-01T00:00:00Z" });
    const { r } = await evaluateWith(PINNED, { fetch: http(REPO) }, { [RECORD]: stale });
    expect(r.state).toBe("established");
    const second = harness(
      PINNED,
      { ...(await built(PINNED)), [RECORD]: stale },
      { fetch: http(REPO) },
    );
    await externalIntegrations.evaluate(second.ctx);
    const again = await externalIntegrations.evaluate(second.ctx);
    expect(again.observed[3]).toMatch(/0\.0 h old: within 6 h/);
  });
});

describe("externalIntegrations.evaluate saving the record", () => {
  async function failingWrite(failing: string, fetch: RunResult): Promise<Harness["ctx"]> {
    const h = harness(PINNED, await built(PINNED), { fetch });
    const write = h.ctx.writeWorkFile;
    h.ctx.writeWorkFile = async (rel, content) => {
      if (rel === failing) throw new Error(`refusing to write through a symlink at .work/${rel}`);
      return write(rel, content);
    };
    return h.ctx;
  }

  test("an unwritable record is not-established, naming the path and error", async () => {
    const ctx = await failingWrite("integrations/github-repo.json", http(REPO));
    const r = await externalIntegrations.evaluate(ctx);
    expect(r.state).toBe("not-established");
    expect(r.gap).toMatch(
      /^could not write \.work\/integrations\/github-repo\.json: refusing to write through a sym/,
    );
    expect(r.observed).toContain(
      "could not write .work/integrations/github-repo.json: " +
        "refusing to write through a symlink at .work/integrations/github-repo.json",
    );
    expect(r.observed).toContain(
      "GET https://api.github.com/repos/octo/hello at " + "2026-10-27T12:00:00.000Z: HTTP 200",
    );
    expect(r.evidencePaths).toEqual(["/repo_studio/.work/integrations/github-repo.response.txt"]);
    expect(r.targetRevision).toBe(SHA);
  });

  test("a failed write after a blocked response is not-established too", async () => {
    const ctx = await failingWrite("integrations/github-repo.response.txt", http({}, 404));
    const r = await externalIntegrations.evaluate(ctx);
    expect(r.state).toBe("not-established");
    expect(r.gap).toMatch(/^could not write \.work\/integrations\/github-repo\.response\.txt: /);
    expect(r.evidencePaths).toEqual([]);
  });
});

describe("externalIntegrations.evaluate revision", () => {
  test("records an unknown revision when git rev-parse fails", async () => {
    const { r } = await evaluateWith(PINNED, { fetch: http(REPO), revParse: fail(128, "nope") });
    expect(r.targetRevision).toBe("unknown");
    expect(r.ranAt).toBe(NOW.toISOString());
  });
});
