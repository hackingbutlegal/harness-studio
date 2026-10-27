import { expect, test } from "vitest";

import { BadRequestError } from "@/lib/api/errors";
import { handleJson } from "@/lib/api/http";
import { getSessionToken } from "@/lib/safety/auth";

function post(body: string, headers: Record<string, string> = {}): Request {
  return new Request("http://127.0.0.1:3000/api/x", {
    method: "POST",
    body,
    headers: { "content-type": "application/json", ...headers },
  });
}

const authed = (): Record<string, string> => ({
  host: "127.0.0.1:3000",
  "x-harness-token": getSessionToken(),
});

const echo = async (body: unknown): Promise<unknown> => ({ echoed: body });

test("a write call without the token is 401 and the handler never runs", async () => {
  let ran = false;
  const res = await handleJson(post("{}", { host: "127.0.0.1:3000" }), "write", async () => {
    ran = true;
  });
  expect(res.status).toBe(401);
  expect(await res.json()).toEqual({ refused: "unauthorized", reason: expect.any(String) });
  expect(ran).toBe(false);
});

test("a run call with the token but a foreign Origin is 401", async () => {
  const req = post("{}", { ...authed(), origin: "https://evil.example" });
  const res = await handleJson(req, "run", echo);
  expect(res.status).toBe(401);
  expect((await res.json()).reason).toContain("origin");
});

test("a run call with the token but a foreign Host is 401", async () => {
  const req = post("{}", { ...authed(), host: "evil.example" });
  const res = await handleJson(req, "run", echo);
  expect(res.status).toBe(401);
  expect((await res.json()).reason).toContain("host");
});

test("an authorized call returns the handler result as JSON", async () => {
  const res = await handleJson(post('{"a":1}', authed()), "write", echo);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ echoed: { a: 1 } });
});

test("a read call needs no token", async () => {
  const res = await handleJson(post('{"a":1}'), "read", echo);
  expect(res.status).toBe(200);
});

test("the tier can be chosen from the body", async () => {
  const tierFor = (body: unknown) =>
    typeof body === "object" && body !== null && "confirm" in body ? "write" : "read";
  expect((await handleJson(post('{"confirm":1}'), tierFor, echo)).status).toBe(401);
  expect((await handleJson(post('{"repoPath":"/r"}'), tierFor, echo)).status).toBe(200);
});

test("a non-JSON body is 400", async () => {
  const res = await handleJson(post("not json", authed()), "write", echo);
  expect(res.status).toBe(400);
  expect(await res.json()).toEqual({ error: "request body must be valid JSON" });
});

test("a BadRequestError is 400 with its message", async () => {
  const res = await handleJson(post("{}", authed()), "write", async () => {
    throw new BadRequestError("bad input: missing field");
  });
  expect(res.status).toBe(400);
  expect(await res.json()).toEqual({ error: "bad input: missing field" });
});

test("any other thrown error is 500 with its message", async () => {
  const res = await handleJson(post("{}", authed()), "write", async () => {
    throw new Error("disk full");
  });
  expect(res.status).toBe(500);
  expect(await res.json()).toEqual({ error: "disk full" });
});

test("a text/plain POST is 415 and the handler never runs", async () => {
  let ran = false;
  const req = post('{"repoPath":"/r"}', { "content-type": "text/plain" });
  const res = await handleJson(req, "read", async () => {
    ran = true;
  });
  expect(res.status).toBe(415);
  expect(ran).toBe(false);
});

test("a JSON content type with a charset is accepted", async () => {
  const req = post("{}", { "content-type": "application/json; charset=utf-8" });
  expect((await handleJson(req, "read", echo)).status).toBe(200);
});

test("a read call with a foreign Origin is 401", async () => {
  const req = post('{"repoPath":"/r"}', { origin: "https://evil.example" });
  const res = await handleJson(req, "read", echo);
  expect(res.status).toBe(401);
  expect((await res.json()).reason).toBe("origin not loopback: evil.example");
});

test("a returned Response passes through", async () => {
  const res = await handleJson(post("{}", authed()), "run", async () =>
    Response.json({ error: "missing" }, { status: 404 }),
  );
  expect(res.status).toBe(404);
});
