import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { POST as applyPost } from "@/app/api/apply/route";
import { POST as evaluatePost } from "@/app/api/evaluate/route";
import { GET as jobGet, POST as jobPost } from "@/app/api/jobs/[id]/route";
import { POST as labPost } from "@/app/api/lab/route";
import { POST as onboardPost } from "@/app/api/onboard/route";
import { POST as planPost } from "@/app/api/plan/route";
import { startJob, waitForJob } from "@/lib/jobs/job-runner";
import { getSessionToken } from "@/lib/safety/auth";

const LOOPBACK = { host: "127.0.0.1:3000", "content-type": "application/json" };

function post(body: unknown, headers: Record<string, string> = LOOPBACK): Request {
  return new Request("http://127.0.0.1:3000/api/x", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

function ctx(id: string): { params: Promise<{ id: string }> } {
  return { params: Promise.resolve({ id }) };
}

let workDir: string;

beforeEach(async () => {
  workDir = await mkdtemp(join(tmpdir(), "routes-"));
});

afterEach(async () => {
  await rm(workDir, { recursive: true, force: true });
});

describe("write and run routes without the token", () => {
  const cases: [string, () => Promise<Response>][] = [
    ["plan", () => planPost(post({ targetId: "t", component: "local-validation" }))],
    ["apply", () => applyPost(post({ targetId: "t", planId: "p" }))],
    ["lab", () => labPost(post({ targetId: "t", action: "status" }))],
    ["evaluate", () => evaluatePost(post({ targetId: "t", component: "local-validation" }))],
    ["jobs cancel", () => jobPost(post({ action: "cancel" }), ctx("j"))],
    ["onboard confirm", () => onboardPost(post({ confirm: {} }))],
  ];

  test.each(cases)("%s is 401", async (_name, call) => {
    const res = await call();
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({
      refused: "unauthorized",
      reason: "missing x-harness-token",
    });
  });
});

describe("read routes without the token", () => {
  test("onboard detect proceeds past auth to body validation", async () => {
    const res = await onboardPost(post({ repoPath: 5 }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("repoPath");
  });

  test("jobs GET proceeds past auth: 404 for an unknown job", async () => {
    const res = await jobGet(
      new Request("http://127.0.0.1:3000/api/jobs/x", { headers: LOOPBACK }),
      ctx("x"),
    );
    expect(res.status).toBe(404);
  });

  test("jobs GET streams a known job as server-sent events", async () => {
    const job = startJob(workDir, "route-test", async () => {});
    await waitForJob(job.id);
    const req = new Request("http://127.0.0.1:3000/api/jobs/x", { headers: LOOPBACK });
    const res = await jobGet(req, ctx(job.id));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    expect(await res.text()).toContain("job done");
  });

  test("jobs GET with a foreign Origin is 401", async () => {
    const headers = { ...LOOPBACK, origin: "https://evil.example" };
    const req = new Request("http://127.0.0.1:3000/api/jobs/x", { headers });
    expect((await jobGet(req, ctx("x"))).status).toBe(401);
  });
});

describe("jobs cancel with the token", () => {
  const authed = { ...LOOPBACK, "x-harness-token": getSessionToken() };

  test("cancels a running job", async () => {
    const job = startJob(workDir, "route-test", async (_emit, signal) => {
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
    });
    const res = await jobPost(post({ action: "cancel" }, authed), ctx(job.id));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect((await waitForJob(job.id)).state).toBe("cancelled");
  });

  test.each(["lab-start", "lab-stop"])("refuses to cancel a %s job", async (kind) => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const job = startJob(workDir, kind, async () => gate);
    const res = await jobPost(post({ action: "cancel" }, authed), ctx(job.id));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      refused: job.id,
      reason: "lab jobs cannot be interrupted; wait for the adapter",
    });
    release();
    expect((await waitForJob(job.id)).state).toBe("done");
  });

  test("is 404 for an unknown job and 400 for a bad body", async () => {
    expect((await jobPost(post({ action: "cancel" }, authed), ctx("nope"))).status).toBe(404);
    expect((await jobPost(post({ action: "stop" }, authed), ctx("nope"))).status).toBe(400);
  });
});
