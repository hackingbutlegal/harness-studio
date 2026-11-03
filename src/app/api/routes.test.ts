import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { POST as applyPost } from "@/app/api/apply/route";
import { POST as autoBuildPost } from "@/app/api/auto-build/route";
import { POST as buildApplyPost } from "@/app/api/build/apply/route";
import { POST as buildPlanPost } from "@/app/api/build/plan/route";
import { POST as codeGraphPost } from "@/app/api/code-graph/route";
import { POST as baselinePost } from "@/app/api/baseline/route";
import { POST as evaluateAllPost } from "@/app/api/evaluate-all/route";
import { POST as evaluatePost } from "@/app/api/evaluate/route";
import { GET as jobGet, POST as jobPost } from "@/app/api/jobs/[id]/route";
import { POST as labPost } from "@/app/api/lab/route";
import { POST as onboardPost } from "@/app/api/onboard/route";
import { POST as planPost } from "@/app/api/plan/route";
import { POST as settingsProposalPost } from "@/app/api/settings-proposal/route";
import { GET as proposalPromptGet } from "@/app/api/targets/[id]/settings-proposal-prompt/route";
import { GET as buildGet } from "@/app/api/targets/[id]/build/route";
import { GET as fileGet } from "@/app/api/targets/[id]/file/route";
import { DELETE as targetDelete, GET as targetGet } from "@/app/api/targets/[id]/route";
import { GET as targetsGet } from "@/app/api/targets/route";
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

function del(headers: Record<string, string> = LOOPBACK): Request {
  return new Request("http://127.0.0.1:3000/api/x", { method: "DELETE", headers, body: "{}" });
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
    ["build plan", () => buildPlanPost(post({ targetId: "t", components: ["hooks"] }))],
    ["build apply", () => buildApplyPost(post({ targetId: "t", planId: "p" }))],
    ["lab", () => labPost(post({ targetId: "t", action: "status" }))],
    ["evaluate", () => evaluatePost(post({ targetId: "t", component: "local-validation" }))],
    ["evaluate-all", () => evaluateAllPost(post({ targetId: "t" }))],
    ["baseline", () => baselinePost(post({ targetId: "t", action: "capture" }))],
    ["auto-build", () => autoBuildPost(post({ targetId: "t" }))],
    ["settings-proposal", () => settingsProposalPost(post({ targetId: "t", component: "hooks" }))],
    ["code-graph", () => codeGraphPost(post({ targetId: "t" }))],
    ["jobs cancel", () => jobPost(post({ action: "cancel" }), ctx("j"))],
    ["onboard confirm", () => onboardPost(post({ confirm: {} }))],
    ["target delete", () => targetDelete(del(), ctx("t"))],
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

  test("targets GET proceeds past auth and answers JSON", async () => {
    const res = await targetsGet(
      new Request("http://127.0.0.1:3000/api/targets", { headers: LOOPBACK }),
    );
    expect(res.status).toBe(200);
    expect(Array.isArray(await res.json())).toBe(true);
  });

  test("target and file GETs are 404 for an unknown target", async () => {
    const id = "no-such-target-for-route-test";
    const req = new Request("http://127.0.0.1:3000/api/targets/x?path=.work/a.md", {
      headers: LOOPBACK,
    });
    expect((await targetGet(req, ctx(id))).status).toBe(404);
    expect((await fileGet(req, ctx(id))).status).toBe(404);
    expect((await buildGet(req, ctx(id))).status).toBe(404);
  });

  test("the proposal prompt GET is 400 for an unknown component, 404 for an unknown target", async () => {
    const id = "no-such-target-for-route-test";
    const bad = new Request(
      "http://127.0.0.1:3000/api/targets/x/settings-proposal-prompt?component=nope",
      {
        headers: LOOPBACK,
      },
    );
    expect((await proposalPromptGet(bad, ctx(id))).status).toBe(400);
    const ok = new Request(
      "http://127.0.0.1:3000/api/targets/x/settings-proposal-prompt?component=hooks",
      {
        headers: LOOPBACK,
      },
    );
    expect((await proposalPromptGet(ok, ctx(id))).status).toBe(404);
  });

  test.each([
    ["targets", () => targetsGet],
    ["target", () => (req: Request) => targetGet(req, ctx("t"))],
  ] as const)("%s GET with a foreign Origin is 401", async (_name, get) => {
    const headers = { ...LOOPBACK, origin: "https://evil.example" };
    const res = await get()(new Request("http://127.0.0.1:3000/api/targets", { headers }));
    expect(res.status).toBe(401);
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

  test("baseline is 400 for a bad body before touching any target", async () => {
    const res = await baselinePost(post({ targetId: "t", action: "erase" }, authed));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("baseline");
  });

  test("code-graph is 400 for a bad body and 404 for an unknown target", async () => {
    const bad = await codeGraphPost(post({ targetId: 5 }, authed));
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toContain("code-graph");
    const unknown = await codeGraphPost(
      post({ targetId: "no-such-target-for-route-test" }, authed),
    );
    expect(unknown.status).toBe(404);
  });

  test("is 404 for an unknown job and 400 for a bad body", async () => {
    expect((await jobPost(post({ action: "cancel" }, authed), ctx("nope"))).status).toBe(404);
    expect((await jobPost(post({ action: "stop" }, authed), ctx("nope"))).status).toBe(400);
  });
});
