import { describe, expect, test } from "vitest";

import { isSafeSlug } from "@/lib/components/external-integrations/config";
import {
  assessResponse,
  fetchArgs,
  lookupField,
  slugFromRemote,
  splitStatus,
  transportBlocker,
} from "@/lib/components/external-integrations/github";

const REPO = { full_name: "Octo/Hello", default_branch: "main", pushed_at: "2026-10-26T10:00:00Z" };

function ok(body: unknown, status = 200): { status: number; body: string } {
  return { status, body: JSON.stringify(body) };
}

describe("slugFromRemote", () => {
  test.each([
    ["git@github.com:octo/hello.git", "octo/hello"],
    ["git@github.com:octo/hello", "octo/hello"],
    ["https://github.com/octo/hello.git\n", "octo/hello"],
    ["https://github.com/octo/hello", "octo/hello"],
    ["https://github.com/octo/.github.git", "octo/.github"],
    ["https://github.com/my-org/repo_name.v2", "my-org/repo_name.v2"],
  ])("accepts %j as %s", (remote, slug) => {
    expect(slugFromRemote(remote)).toBe(slug);
  });

  test.each([
    "ssh://git@github.com/octo/hello.git",
    "https://user:token@github.com/octo/hello.git",
    "https://gitlab.com/octo/hello.git",
    "https://github.com.evil.example/octo/hello",
    "http://github.com/octo/hello",
    "https://github.com/octo/hello/",
    "https://github.com/octo/hello?token=x",
    "https://github.com/octo",
    "https://github.com/octo/hello/extra",
    "https://github.com/../hello",
    "git@github.com:octo/..",
    " git@github.com:octo/hello",
    "",
  ])("refuses %j", (remote) => {
    expect(slugFromRemote(remote)).toBeUndefined();
  });
});

describe("isSafeSlug", () => {
  test("refuses . and .. on either side but allows dotted names", () => {
    expect(isSafeSlug("octo/.github")).toBe(true);
    expect(isSafeSlug("./hello")).toBe(false);
    expect(isSafeSlug("octo/..")).toBe(false);
    expect(isSafeSlug("octo/hello/x")).toBe(false);
  });
});

describe("fetchArgs", () => {
  test("is the fixed bounded argv: https only, no redirects, no credentials", () => {
    expect(fetchArgs("octo/hello")).toEqual([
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
      "--",
      "https://api.github.com/repos/octo/hello",
    ]);
  });
});

describe("splitStatus", () => {
  test("splits the trailing status line off the body", () => {
    expect(splitStatus('{"a":1}\n200')).toEqual({ body: '{"a":1}', status: 200 });
    expect(splitStatus("line1\nline2\n404")).toEqual({ body: "line1\nline2", status: 404 });
    expect(splitStatus("\n204")).toEqual({ body: "", status: 204 });
  });

  test("reports no status when the last line is not three digits", () => {
    expect(splitStatus("no newline").status).toBeUndefined();
    expect(splitStatus("body\nabc").status).toBeUndefined();
  });
});

describe("lookupField", () => {
  test("follows dotted paths through own properties only", () => {
    const value = { owner: { login: "octo" }, topics: ["a"], homepage: null };
    expect(lookupField(value, "owner.login")).toBe("octo");
    expect(lookupField(value, "topics.0")).toBe("a");
    expect(lookupField(value, "homepage")).toBeNull();
    expect(lookupField(value, "owner.missing")).toBeUndefined();
    expect(lookupField(value, "constructor")).toBeUndefined();
    expect(lookupField("text", "length")).toBeUndefined();
  });
});

describe("assessResponse", () => {
  test("a 2xx with the right identity and every field has no blocker", () => {
    const a = assessResponse(ok(REPO), "octo/hello", ["default_branch", "pushed_at"]);
    expect(a.blocker).toBeUndefined();
    expect(a.missing).toEqual([]);
    expect(a.fields).toEqual([
      { name: "full_name", value: "Octo/Hello" },
      { name: "default_branch", value: "main" },
      { name: "pushed_at", value: "2026-10-26T10:00:00Z" },
    ]);
  });

  test("identity comes first: a wrong full_name blocks even with every field present", () => {
    const a = assessResponse(ok({ ...REPO, full_name: "other/repo" }), "octo/hello", []);
    expect(a.blocker?.what).toBe('wrong identity: full_name is "other/repo", not octo/hello');
    expect(a.blocker?.next).toMatch(/do not use any field/);
  });

  test("a missing or non-string full_name is a wrong identity", () => {
    const missing = assessResponse(ok({ default_branch: "main" }), "octo/hello", []);
    expect(missing.blocker?.what).toBe("wrong identity: full_name is missing, not octo/hello");
    expect(missing.missing).toEqual(["full_name"]);
    const numeric = assessResponse(ok({ full_name: 7 }), "octo/hello", []);
    expect(numeric.blocker?.what).toMatch(/full_name is 7/);
  });

  test("a missing required field blocks and is named", () => {
    const a = assessResponse(ok(REPO), "octo/hello", ["default_branch", "archived", "x.y"]);
    expect(a.missing).toEqual(["archived", "x.y"]);
    expect(a.blocker?.what).toBe("the response lacks required field(s): archived, x.y");
    expect(a.blocker?.next).toMatch(/requiredFields/);
  });

  test("a null required field counts as missing", () => {
    const a = assessResponse(ok({ ...REPO, pushed_at: null }), "octo/hello", ["pushed_at"]);
    expect(a.missing).toEqual(["pushed_at"]);
    expect(a.fields.map((f) => f.name)).toEqual(["full_name"]);
    expect(a.blocker?.what).toBe("the response lacks required field(s): pushed_at");
    expect(a.blocker?.next).toMatch(/a null value counts as missing/);
  });

  test("a null full_name is a missing identity", () => {
    const a = assessResponse(ok({ ...REPO, full_name: null }), "octo/hello", []);
    expect(a.missing).toEqual(["full_name"]);
    expect(a.blocker?.what).toBe("wrong identity: full_name is missing, not octo/hello");
  });

  test("a 2xx body that is not JSON blocks", () => {
    const a = assessResponse({ status: 200, body: "<html>" }, "octo/hello", []);
    expect(a.blocker?.what).toBe("GitHub answered HTTP 200 but the body is not JSON");
    expect(a.fields).toEqual([]);
  });

  test.each([
    [301, /renamed or transferred/],
    [404, /does not exist or is private.*never add a token/],
    [403, /rate limit/],
    [429, /rate limit/],
    [500, /evaluate again later/],
  ])("HTTP %i blocks with a matching next action", (status, next) => {
    const a = assessResponse(ok(REPO, status), "octo/hello", []);
    expect(a.blocker?.what).toBe(`GitHub answered HTTP ${status}, not a success status`);
    expect(a.blocker?.next).toMatch(next);
  });
});

describe("transportBlocker", () => {
  test("names curl's exit code and keeps its output", () => {
    const b = transportBlocker(28, "curl: (28) Operation timed out");
    expect(b.what).toBe(
      "transport failure: curl exited 28 with no HTTP response: curl: (28) Operation timed out",
    );
    expect(b.next).toMatch(/api\.github\.com/);
    expect(transportBlocker(6, "").what).toBe(
      "transport failure: curl exited 6 with no HTTP response",
    );
  });
});
