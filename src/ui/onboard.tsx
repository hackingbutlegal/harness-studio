"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { decisions as localValidationDecisions } from "@/lib/components/local-validation/guide";
import type { UsageMode } from "@/lib/config/studio";
import type { DraftConfig } from "@/lib/onboarding/detect";
import { buttonClass } from "@/ui/accent";
import { api, errorText } from "@/ui/api";
import { DecisionList } from "@/ui/decisions";
import { draftToConfig, readinessExample, storedIdIn, studioPathOf, withStudio } from "@/ui/draft";
import {
  composeFile,
  initialRunForm,
  mergeRunForm,
  missingFields,
  runMethodOptions,
  selectMethod,
  unsupportedLines,
  type RunForm,
} from "@/ui/run-method";
import { UsageChoice } from "@/ui/studio-usage";
import { useToken } from "@/ui/token-context";

function DraftNotes({ draft, storedId }: { draft: DraftConfig; storedId: string | undefined }) {
  return (
    <div className="field">
      <h3>What detection found</h3>
      {storedId !== undefined && (
        <p className="notice notice--error">
          Target {storedId} already exists.{" "}
          <Link href={`/targets/${encodeURIComponent(storedId)}`}>Open its page</Link> to edit it,
          or change the id below to save a new target.
        </p>
      )}
      {draft.ambiguities.length > 0 ? (
        <ul>
          {draft.ambiguities.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      ) : (
        <p>Nothing uncertain. Still read the settings before saving.</p>
      )}
      <p className="hint">
        Run methods detected: {draft.candidates.map((c) => c.kind).join(", ") || "none"}
      </p>
    </div>
  );
}

/** Example tasks shown under the Task field; choosing one fills the field. */
const TASK_EXAMPLES = [
  "Vulnerability research against a locally run, isolated instance",
  "Find bugs in how the command line tools handle input",
  "Review authentication and session handling for logic flaws",
  "Trace how uploaded files are parsed and stored",
  "Check whether dependencies with known vulnerabilities are reachable",
];

function TaskField({ task, onChange }: { task: string; onChange: (task: string) => void }) {
  return (
    <div className="field">
      <label htmlFor="draft-task">Task</label>
      <input
        id="draft-task"
        className="input"
        value={task}
        onChange={(event) => onChange(event.target.value)}
        placeholder={TASK_EXAMPLES[0]}
        required
      />
      <p className="hint">
        One sentence on what you want the agent to do in this repo. The baseline survey asks about
        this task and Memory&apos;s first thread starts from it, so write the real one. Or choose an
        example:
      </p>
      <ul className="examples" aria-label="Example tasks">
        {TASK_EXAMPLES.map((example) => (
          <li key={example}>
            <button
              type="button"
              className="button button--quiet"
              onClick={() => onChange(example)}
            >
              {example}
            </button>
          </li>
        ))}
      </ul>
      <details className="fold">
        <summary>What you will decide</summary>
        <DecisionList decisions={localValidationDecisions()} compact />
      </details>
    </div>
  );
}

/** Why the settings text cannot be saved, or null when it is one JSON object. */
function settingsProblem(text: string): string | null {
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return "Other settings must be one JSON object.";
    }
    return null;
  } catch (error) {
    return `Other settings must be valid JSON: ${errorText(error)}`;
  }
}

/** Refuses to replace a stored target: confirm overwrites by id, and ids come from folders. */
async function takenIdMessage(config: Record<string, unknown>): Promise<string | null> {
  const existing = (await api.targets()).find((t) => t.id === config["id"]);
  if (existing === undefined) return null;
  return (
    `Target id ${existing.id} is already used by ${existing.repoPath ?? "another target"}. ` +
    "Change the id to save a new target, or edit that target from its own page."
  );
}

function RunMethodFields({
  draft,
  form,
  onChange,
}: {
  draft: DraftConfig;
  form: RunForm;
  onChange: (form: RunForm) => void;
}) {
  const unsupported = unsupportedLines(draft);
  return (
    <>
      <TaskField task={form.task} onChange={(task) => onChange({ ...form, task })} />
      <fieldset className="choices">
        <legend>How the studio runs this repo</legend>
        {runMethodOptions(draft).map((option) => (
          <label key={option.key} className="choice">
            <input
              type="radio"
              name="run-method"
              checked={form.method === option.key}
              onChange={() => onChange(selectMethod(draft, form, option.key))}
            />
            <span>{option.label}</span>
          </label>
        ))}
        {unsupported.map((line) => (
          <p key={line} className="hint">
            {line}
          </p>
        ))}
      </fieldset>
      {composeFile(form.method) !== null && (
        <div className="field">
          <label htmlFor="draft-project">Compose project name</label>
          <input
            id="draft-project"
            className="input input--mono"
            value={form.project}
            onChange={(event) => onChange({ ...form, project: event.target.value })}
            spellCheck={false}
            required
          />
          <p className="hint">
            Passed to Docker Compose as the project name, so the studio finds the containers it
            starts.
          </p>
        </div>
      )}
    </>
  );
}

/** Ids of the stored targets. Empty until loaded; the server refuses a taken id regardless. */
function useStoredIds(): string[] {
  const [ids, setIds] = useState<string[]>([]);
  useEffect(() => {
    api
      .targets()
      .then((items) => setIds(items.map((item) => item.id)))
      .catch(() => setIds([]));
  }, []);
  return ids;
}

function missingForSave(
  form: RunForm,
  jsonProblem: string | null,
  storedId: string | undefined,
): string[] {
  const missing = missingFields(form);
  if (jsonProblem !== null) missing.push("valid JSON");
  if (storedId !== undefined) missing.push("an unused id");
  return missing;
}

/**
 * The full config JSON and the readiness example, folded until the person opens them. Saving
 * needs neither, so they stay out of the way; a JSON problem or a taken id holds the fold open
 * so the thing to fix is on screen.
 */
export function OtherSettings({
  text,
  problem,
  mustShow,
  example,
  onChange,
}: {
  text: string;
  problem: string | null;
  mustShow: boolean;
  example: unknown;
  onChange: (text: string) => void;
}) {
  const [opened, setOpened] = useState(false);
  return (
    <details
      className="fold"
      open={opened || mustShow}
      onToggle={(event) => setOpened(event.currentTarget.open)}
    >
      <summary>Other settings to save</summary>
      <div className="field">
        <label htmlFor="draft-config">Everything that will be saved, as JSON</label>
        <textarea
          id="draft-config"
          className="textarea"
          value={text}
          onChange={(event) => onChange(event.target.value)}
          spellCheck={false}
          aria-invalid={problem !== null}
        />
        {problem !== null && <p className="notice notice--error">{problem}</p>}
        <p className="hint">
          You can save without readiness probes. Local Validation stays "not established" until it
          has three: reach (the app answers), tool (a needed tool works) and normal-operation (a
          harmless request that travels the dependency chain). Example:
        </p>
        <pre className="file">{JSON.stringify(example, null, 2)}</pre>
      </div>
    </details>
  );
}

function SaveDraft({ draft, repoPath }: { draft: DraftConfig; repoPath: string }) {
  const { token } = useToken();
  const router = useRouter();
  const [text, setText] = useState(() => JSON.stringify(draftToConfig(draft, repoPath), null, 2));
  const [form, setForm] = useState(() => initialRunForm(draft));
  const [usage, setUsage] = useState<UsageMode>("run-from-studio");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ id: string; notes: string[] } | null>(null);
  const storedId = storedIdIn(text, useStoredIds());
  const jsonProblem = settingsProblem(text);
  const missing = missingForSave(form, jsonProblem, storedId);
  const save = async () => {
    setError(null);
    try {
      const edited = mergeRunForm(JSON.parse(text) as Record<string, unknown>, form);
      const config = withStudio(edited, studioPathOf(draft, repoPath), usage);
      const taken = await takenIdMessage(config);
      if (taken !== null) return setError(taken);
      const result = await api.confirm(token ?? "", config);
      if ("refused" in result) return setError(result.reason);
      const href = `/targets/${encodeURIComponent(result.stored.id)}/build`;
      if (result.notes.length === 0) router.push(href);
      else setSaved({ id: result.stored.id, notes: result.notes });
    } catch (caught) {
      setError(errorText(caught));
    }
  };
  if (saved !== null) return <SavedNotes saved={saved} />;
  return (
    <div className="field">
      <DraftNotes draft={draft} storedId={storedId} />
      <RunMethodFields draft={draft} form={form} onChange={setForm} />
      <UsageChoice studioPath={studioPathOf(draft, repoPath)} usage={usage} onChange={setUsage} />
      <OtherSettings
        text={text}
        problem={jsonProblem}
        mustShow={jsonProblem !== null || storedId !== undefined}
        example={readinessExample(draft)}
        onChange={setText}
      />
      {error !== null && <p className="notice notice--error">{error}</p>}
      <div className="actions">
        <button
          type="button"
          className="button"
          onClick={save}
          disabled={token === null || missing.length > 0}
        >
          Save target
        </button>
        {token === null && <span className="hint">Paste the token at the top to save.</span>}
        {missing.length > 0 && <span className="hint">Still needed: {missing.join(", ")}.</span>}
      </div>
    </div>
  );
}

function SavedNotes({ saved }: { saved: { id: string; notes: string[] } }) {
  return (
    <div className="field">
      <p>Target saved. Before you continue:</p>
      <ul>
        {saved.notes.map((note) => (
          <li key={note}>{note}</li>
        ))}
      </ul>
      <Link href={`/targets/${encodeURIComponent(saved.id)}/build`}>Open the Build page</Link>
    </div>
  );
}

/** Points the studio at a repo: detect a draft, edit it, save it as a target. */
export function Onboard() {
  const [repoPath, setRepoPath] = useState("");
  const [draft, setDraft] = useState<{ run: number; repoPath: string; draft: DraftConfig } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const detect = async () => {
    setError(null);
    try {
      const detected = await api.detect(repoPath);
      setDraft((prev) => ({ run: (prev?.run ?? 0) + 1, repoPath, draft: detected }));
    } catch (caught) {
      setError(errorText(caught));
    }
  };
  return (
    <section className="sheet" aria-labelledby="onboard-heading">
      <h2 id="onboard-heading">Onboard a repo</h2>
      <form
        className="field"
        onSubmit={(event) => {
          event.preventDefault();
          void detect();
        }}
      >
        <label htmlFor="repo-path">Absolute path to the target repo</label>
        <div className="actions">
          <input
            id="repo-path"
            className="input input--mono"
            value={repoPath}
            onChange={(event) => setRepoPath(event.target.value)}
            placeholder="/Users/you/code/app"
            size={48}
          />
          <button
            type="submit"
            className={buttonClass(draft === null)}
            disabled={repoPath.trim() === ""}
          >
            Detect settings
          </button>
        </div>
        <p className="hint">
          Detection only reads the repo. Nothing is written until you save, and then only to the
          studio folder next to it.
        </p>
      </form>
      {error !== null && <p className="notice notice--error">{error}</p>}
      {draft !== null && (
        <SaveDraft key={draft.run} draft={draft.draft} repoPath={draft.repoPath} />
      )}
    </section>
  );
}
