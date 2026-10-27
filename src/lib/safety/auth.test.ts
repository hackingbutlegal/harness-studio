import { describe, expect, test, vi } from "vitest";

import { authorizeRequest, getSessionToken, sessionToken } from "@/lib/safety/auth";

function reqWith(headers: Record<string, string>): { headers: Headers } {
  return { headers: new Headers(headers) };
}

describe("session token", () => {
  test("is 64 hex chars and stable across calls", () => {
    expect(getSessionToken()).toMatch(/^[0-9a-f]{64}$/);
    expect(getSessionToken()).toBe(getSessionToken());
    expect(sessionToken()).toBe(getSessionToken());
  });

  test("is shared by a separately evaluated copy of the module", async () => {
    const token = getSessionToken();
    vi.resetModules();
    const fresh = await import("@/lib/safety/auth");
    expect(fresh.getSessionToken()).toBe(token);
  });
});

describe("read tier", () => {
  test("needs no token", () => {
    expect(authorizeRequest(reqWith({}), "read").ok).toBe(true);
  });

  test("accepts a loopback Host and Origin without a token", () => {
    const r = authorizeRequest(
      reqWith({ host: "localhost:3000", origin: "http://localhost:3000" }),
      "read",
    );
    expect(r).toEqual({ ok: true });
  });

  test("rejects a foreign Origin", () => {
    const r = authorizeRequest(
      reqWith({ host: "127.0.0.1:3000", origin: "https://evil.example" }),
      "read",
    );
    expect(r).toEqual({ ok: false, reason: "origin not loopback: evil.example" });
  });

  test("rejects a foreign Host", () => {
    const r = authorizeRequest(reqWith({ host: "rebound.example:3000" }), "read");
    expect(r).toEqual({ ok: false, reason: "host not loopback: rebound.example" });
  });
});

describe("write tier", () => {
  test("rejects a missing token", () => {
    const r = authorizeRequest(reqWith({ host: "127.0.0.1:3000" }), "write");
    expect(r).toEqual({ ok: false, reason: expect.stringContaining("token") });
  });

  test("accepts a matching token on loopback", () => {
    const r = authorizeRequest(
      reqWith({ host: "127.0.0.1:3000", "x-harness-token": getSessionToken() }),
      "write",
    );
    expect(r).toEqual({ ok: true });
  });

  test("rejects a wrong-length token without throwing", () => {
    const r = authorizeRequest(reqWith({ host: "127.0.0.1", "x-harness-token": "abc" }), "write");
    expect(r).toEqual({ ok: false, reason: expect.stringContaining("token mismatch") });
  });

  test("rejects a same-length wrong token and never echoes the real one", () => {
    const wrong = "0".repeat(getSessionToken().length);
    const r = authorizeRequest(reqWith({ host: "127.0.0.1", "x-harness-token": wrong }), "write");
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain(getSessionToken());
  });

  test("rejects a missing Host", () => {
    const r = authorizeRequest(reqWith({ "x-harness-token": getSessionToken() }), "write");
    expect(r).toEqual({ ok: false, reason: expect.stringContaining("host") });
  });

  test("rejects a loopback Host with a cross-origin Origin", () => {
    const r = authorizeRequest(
      reqWith({
        host: "127.0.0.1:3000",
        origin: "https://evil.example",
        "x-harness-token": getSessionToken(),
      }),
      "write",
    );
    expect(r).toEqual({
      ok: false,
      reason: expect.stringContaining("origin not loopback: evil.example"),
    });
  });

  test("rejects a malformed Origin", () => {
    const r = authorizeRequest(
      reqWith({ host: "localhost", origin: "not a url", "x-harness-token": getSessionToken() }),
      "write",
    );
    expect(r).toEqual({ ok: false, reason: "origin not loopback (unparseable)" });
  });

  test("accepts a loopback Host with a loopback Origin", () => {
    const r = authorizeRequest(
      reqWith({
        host: "localhost:3000",
        origin: "http://localhost:3000",
        "x-harness-token": getSessionToken(),
      }),
      "write",
    );
    expect(r).toEqual({ ok: true });
  });

  test("accepts an IPv6 loopback Host", () => {
    const r = authorizeRequest(
      reqWith({ host: "[::1]:3000", "x-harness-token": getSessionToken() }),
      "write",
    );
    expect(r).toEqual({ ok: true });
  });
});

describe("rejected Host and Origin values", () => {
  test.each([
    "localhost/x",
    "evil@127.0.0.1",
    "127.0.0.1.evil.example",
    "localhost\\evil",
    "%6cocalhost",
    "127.0.0.1, evil.example",
    "",
  ])("write rejects Host %j", (host) => {
    const r = authorizeRequest(reqWith({ host, "x-harness-token": getSessionToken() }), "write");
    expect(r.ok).toBe(false);
  });

  test.each(["null", "https://127.0.0.1.evil.example", "http://", ""])(
    "write rejects Origin %j",
    (origin) => {
      const r = authorizeRequest(
        reqWith({ host: "localhost", origin, "x-harness-token": getSessionToken() }),
        "write",
      );
      expect(r.ok).toBe(false);
    },
  );

  test("reasons do not reflect raw header input", () => {
    const r = authorizeRequest(
      reqWith({ host: "evil@127.0.0.1/<script>", "x-harness-token": getSessionToken() }),
      "write",
    );
    expect(r).toEqual({ ok: false, reason: "host not loopback (unparseable)" });
  });

  test("accepts uppercase and IPv6 Host", () => {
    for (const host of ["LOCALHOST:3000", "[::1]:3000"]) {
      const r = authorizeRequest(reqWith({ host, "x-harness-token": getSessionToken() }), "write");
      expect(r).toEqual({ ok: true });
    }
  });
});

describe("run tier", () => {
  test("rejects a missing token on loopback", () => {
    const r = authorizeRequest(reqWith({ host: "localhost:3000" }), "run");
    expect(r).toEqual({ ok: false, reason: expect.stringContaining("token") });
  });

  test("rejects a wrong token on loopback", () => {
    const r = authorizeRequest(
      reqWith({ host: "localhost:3000", "x-harness-token": "nope" }),
      "run",
    );
    expect(r).toEqual({ ok: false, reason: expect.stringContaining("token mismatch") });
  });

  test("rejects a cross-origin host", () => {
    const r = authorizeRequest(
      reqWith({ host: "evil.example", "x-harness-token": getSessionToken() }),
      "run",
    );
    expect(r).toEqual({
      ok: false,
      reason: expect.stringContaining("host not loopback: evil.example"),
    });
  });

  test("accepts a matching token on localhost:3000", () => {
    const r = authorizeRequest(
      reqWith({ host: "localhost:3000", "x-harness-token": getSessionToken() }),
      "run",
    );
    expect(r).toEqual({ ok: true });
  });

  test("rejects a host that merely starts with localhost", () => {
    const r = authorizeRequest(
      reqWith({ host: "localhost.evil.example", "x-harness-token": getSessionToken() }),
      "run",
    );
    expect(r.ok).toBe(false);
  });
});
