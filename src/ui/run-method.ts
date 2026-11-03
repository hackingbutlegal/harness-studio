import type { Candidate, DraftConfig } from "@/lib/onboarding/detect";

const COMPOSE_PREFIX = "compose:";
const NO_RUNTIME_KEY = "no-runtime";
const NO_RUNTIME_LABEL =
  "No managed runtime: you run the app yourself, or there is nothing to run. " +
  "The studio starts and stops nothing.";
const UNSUPPORTED_KINDS: readonly Candidate["kind"][] = [
  "dockerfile",
  "dev-script",
  "package-task",
  "makefile-task",
];

/** One way the studio can run the repo: a radio option. `key` identifies it in the form. */
export interface RunMethodOption {
  key: string;
  label: string;
}

/** The two required settings the form asks for, as the user has entered them. */
export interface RunForm {
  task: string;
  /** The `key` of the chosen option, or null while nothing is chosen. */
  method: string | null;
  /** The compose project name; only used while a compose option is chosen. */
  project: string;
}

function composeKey(path: string): string {
  return `${COMPOSE_PREFIX}${path}`;
}

/** The compose file a method key stands for, or null for no method and for no-runtime. */
export function composeFile(key: string | null): string | null {
  return key?.startsWith(COMPOSE_PREFIX) ? key.slice(COMPOSE_PREFIX.length) : null;
}

/** Lists the run methods the studio supports for this repo: each compose file, then none. */
export function runMethodOptions(draft: DraftConfig): RunMethodOption[] {
  const composePaths = draft.candidates.filter((c) => c.kind === "compose").map((c) => c.path);
  const options = [...new Set(composePaths)].map((path) => ({
    key: composeKey(path),
    label: `Docker Compose: ${path}`,
  }));
  return [...options, { key: NO_RUNTIME_KEY, label: NO_RUNTIME_LABEL }];
}

/** Lists candidates of kinds the studio cannot run yet, one line each, without repeats. */
export function unsupportedLines(draft: DraftConfig): string[] {
  const lines: string[] = [];
  for (const candidate of draft.candidates) {
    if (!UNSUPPORTED_KINDS.includes(candidate.kind)) continue;
    const line = `Detected but not supported yet: ${candidate.kind} ${candidate.path}`;
    if (!lines.includes(line)) lines.push(line);
  }
  return lines;
}

/** The compose project name detection proposed for the option `key`, or "" when none applies. */
function proposedProject(draft: DraftConfig, key: string | null): string {
  const file = composeFile(key);
  const proposal = draft.orchestration;
  if (file === null || proposal?.adapter !== "compose") return "";
  return proposal.handle["file"] === file ? (proposal.handle["project"] ?? "") : "";
}

/**
 * The method the form starts with: detection's proposal when it is among the options, else
 * the only option when there is just one (no compose file means only no managed runtime, and
 * a question with one answer should not block the save), else nothing.
 */
function proposedMethod(draft: DraftConfig): string | null {
  const options = runMethodOptions(draft);
  const proposal = draft.orchestration;
  if (proposal === undefined) return options.length === 1 ? (options[0]?.key ?? null) : null;
  const key =
    proposal.adapter === "compose" ? composeKey(proposal.handle["file"] ?? "") : NO_RUNTIME_KEY;
  return options.some((option) => option.key === key) ? key : null;
}

/** The form as first shown: detection's proposal, or the only option, preselected. */
export function initialRunForm(draft: DraftConfig): RunForm {
  const method = proposedMethod(draft);
  return { task: draft.task ?? "", method, project: proposedProject(draft, method) };
}

/**
 * Chooses a run method. The project name follows detection's proposal for the new option
 * until the user has typed their own, which is kept.
 */
export function selectMethod(draft: DraftConfig, form: RunForm, key: string): RunForm {
  const untouched = form.project === proposedProject(draft, form.method);
  return { ...form, method: key, project: untouched ? proposedProject(draft, key) : form.project };
}

/** Names, in plain words, what must still be filled in before the target can be saved. */
export function missingFields(form: RunForm): string[] {
  const missing: string[] = [];
  if (form.task.trim() === "") missing.push("a task");
  if (form.method === null) missing.push("how the studio runs this repo");
  else if (composeFile(form.method) !== null && form.project.trim() === "") {
    missing.push("a compose project name");
  }
  return missing;
}

/** Lays the form's task and run method over the edited config; the form wins. */
export function mergeRunForm(
  config: Record<string, unknown>,
  form: RunForm,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...config, task: form.task.trim() };
  const file = composeFile(form.method);
  if (file !== null) {
    merged["orchestration"] = {
      adapter: "compose",
      handle: { file, project: form.project.trim() },
    };
  } else if (form.method === NO_RUNTIME_KEY) {
    merged["orchestration"] = { adapter: "no-runtime", handle: {} };
  }
  return merged;
}
