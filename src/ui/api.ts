/** Browser client for the Harness Studio JSON API. Types come from the server modules. */
import type {
  AutoBuildResult,
  BaselineResult,
  BuildPlanResult,
  CodeGraphResult,
  ConfirmResult,
  EvaluateResult,
  LabResult,
  PlanResult,
  RemoveResult,
  SettingsProposalResult,
} from "@/lib/api/handlers";
import type { EvaluateAllResult, FileView, TargetListItem, TargetView } from "@/lib/api/views";
import type { LabAction } from "@/lib/api/lab";
import type { BuildView } from "@/lib/build/view";
import type { ModelAlias } from "@/lib/agent/types";
import type { TargetConfig } from "@/lib/config/target-config";
import type { ApplyResult } from "@/lib/generation/apply";
import type { DraftConfig } from "@/lib/onboarding/detect";
import type { PromptView } from "@/lib/settings-proposal/view";

/** A non-200 answer from the API, with the server's own message. */
export class ApiError extends Error {
  override name = "ApiError";

  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const REJECTED_TOKEN =
  "The server did not accept the token. Paste the token the running server printed into the " +
  "field at the top of the page. A token from an earlier launch no longer works.";

/** Fired on `window` when the server rejects the tab's token, so the header can drop it. */
export const TOKEN_REJECTED_EVENT = "harness-studio:token-rejected";

function tokenRejected(status: number, body: unknown): boolean {
  return status === 401 && (body as { reason?: unknown } | null)?.reason === "token mismatch";
}

function messageOf(status: number, body: unknown): string {
  if (tokenRejected(status, body)) return REJECTED_TOKEN;
  if (body !== null && typeof body === "object") {
    const record = body as { error?: unknown; reason?: unknown };
    if (typeof record.error === "string") return record.error;
    if (typeof record.reason === "string") return record.reason;
  }
  return `The request failed with HTTP ${status}.`;
}

async function parse<T>(res: Response): Promise<T> {
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    throw new ApiError(`HTTP ${res.status}: the response was not JSON`, res.status);
  }
  if (!res.ok) {
    if (tokenRejected(res.status, body)) window.dispatchEvent(new Event(TOKEN_REJECTED_EVENT));
    throw new ApiError(messageOf(res.status, body), res.status);
  }
  return body as T;
}

async function get<T>(path: string): Promise<T> {
  return parse<T>(await fetch(path, { cache: "no-store" }));
}

async function post<T>(path: string, body: unknown, token: string | null): Promise<T> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token !== null) headers["x-harness-token"] = token;
  return parse<T>(await fetch(path, { method: "POST", headers, body: JSON.stringify(body) }));
}

async function del<T>(path: string, token: string): Promise<T> {
  const headers = { "content-type": "application/json", "x-harness-token": token };
  return parse<T>(await fetch(path, { method: "DELETE", headers, body: "{}" }));
}

function targetPath(id: string): string {
  return `/api/targets/${encodeURIComponent(id)}`;
}

export const api = {
  targets: () => get<TargetListItem[]>("/api/targets"),
  target: (id: string) => get<TargetView>(targetPath(id)),
  buildView: (id: string) => get<BuildView>(`${targetPath(id)}/build`),
  file: (id: string, path: string) =>
    get<FileView>(`${targetPath(id)}/file?path=${encodeURIComponent(path)}`),
  detect: (repoPath: string) => post<DraftConfig>("/api/onboard", { repoPath }, null),
  confirm: (token: string, cfg: TargetConfig | Record<string, unknown>, replace = false) =>
    post<ConfirmResult>("/api/onboard", { confirm: cfg, ...(replace ? { replace } : {}) }, token),
  plan: (token: string, targetId: string, component: string) =>
    post<PlanResult>("/api/plan", { targetId, component }, token),
  apply: (token: string, targetId: string, planId: string) =>
    post<ApplyResult>("/api/apply", { targetId, planId }, token),
  buildPlan: (token: string, targetId: string, components: string[]) =>
    post<BuildPlanResult>("/api/build/plan", { targetId, components }, token),
  buildApply: (token: string, targetId: string, planId: string) =>
    post<ApplyResult>("/api/build/apply", { targetId, planId }, token),
  evaluate: (token: string, targetId: string, component: string) =>
    post<EvaluateResult>("/api/evaluate", { targetId, component }, token),
  evaluateAll: (token: string, targetId: string, only?: "unresolved") =>
    post<EvaluateAllResult>(
      "/api/evaluate-all",
      { targetId, ...(only === undefined ? {} : { only }) },
      token,
    ),
  lab: (token: string, targetId: string, action: LabAction) =>
    post<LabResult>("/api/lab", { targetId, action }, token),
  captureBaseline: (token: string, targetId: string, model: ModelAlias, maxBudgetUsd: number) =>
    post<BaselineResult>(
      "/api/baseline",
      { targetId, action: "capture", model, maxBudgetUsd },
      token,
    ),
  compareBaseline: (token: string, targetId: string) =>
    post<BaselineResult>("/api/baseline", { targetId, action: "compare" }, token),
  autoBuild: (token: string, targetId: string, model: ModelAlias, components?: string[]) =>
    post<AutoBuildResult>(
      "/api/auto-build",
      { targetId, model, ...(components === undefined ? {} : { components }) },
      token,
    ),
  proposeSettings: (token: string, targetId: string, component: string) =>
    post<SettingsProposalResult>("/api/settings-proposal", { targetId, component }, token),
  proposalPrompt: (id: string, component: string) =>
    get<PromptView>(
      `${targetPath(id)}/settings-proposal-prompt?component=${encodeURIComponent(component)}`,
    ),
  indexCodeGraph: (token: string, targetId: string) =>
    post<CodeGraphResult>("/api/code-graph", { targetId }, token),
  removeTarget: (token: string, id: string) => del<RemoveResult>(targetPath(id), token),
};

/** Turns any thrown value into the message shown to the user. */
export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
