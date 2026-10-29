"use client";

import { useState } from "react";

import type { SettingsProposalResult } from "@/lib/api/handlers";
import type { EnvelopeNotes } from "@/lib/settings-proposal/envelope";
import type { ProposalRecord } from "@/lib/settings-proposal/record";
import { api, errorText } from "@/ui/api";
import { proposalStatus, proposalSummary } from "@/ui/proposal-text";
import { useToken } from "@/ui/token-context";
import { JobLog } from "@/ui/job-log";
import { useJobEvents } from "@/ui/use-job-events";

type Start = { start: () => void; busy: boolean; line: string | null };

/** Starts a proposal job and follows it; `onSettled` fires when the job ends. */
function useProposalJob(
  targetId: string,
  component: string,
  onSettled: () => void,
): Start & {
  events: ReturnType<typeof useJobEvents>;
} {
  const { token } = useToken();
  const [line, setLine] = useState<string | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const events = useJobEvents(jobId, () => {
    setBusy(false);
    setLine((current) => (current === null ? null : current.replace(/ running$/, " finished")));
    onSettled();
  });
  const start = () => {
    if (token === null) return;
    setBusy(true);
    setLine(null);
    api.proposeSettings(token, targetId, component).then(
      (result: SettingsProposalResult) => {
        if ("refused" in result) {
          setLine(`Refused: ${result.reason}`);
          setBusy(false);
        } else {
          setLine(result.detail);
          setJobId(result.jobId);
        }
      },
      (error: unknown) => {
        setLine(errorText(error));
        setBusy(false);
      },
    );
  };
  return { start, busy, line, events };
}

/** Fetches the copy variant of the prompt and puts it on the clipboard, or shows it. */
function useCopyPrompt(targetId: string, component: string) {
  const [prompt, setPrompt] = useState<string | null>(null);
  const [shown, setShown] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const copy = async () => {
    try {
      const view = await api.proposalPrompt(targetId, component);
      setPrompt(view.prompt);
      try {
        await navigator.clipboard.writeText(view.prompt);
        setNote(
          "Prompt copied. Paste it into Claude Code in the repo, then paste the JSON reply here.",
        );
      } catch {
        setShown(true);
        setNote("Clipboard unavailable. Copy the text below.");
      }
    } catch (error) {
      setNote(errorText(error));
    }
  };
  const toggle = async () => {
    if (prompt === null) {
      try {
        setPrompt((await api.proposalPrompt(targetId, component)).prompt);
      } catch (error) {
        return setNote(errorText(error));
      }
    }
    setShown((current) => !current);
  };
  return { prompt, shown, note, copy, toggle };
}

/**
 * The two actions of a settings block: run a bounded Claude job that fills the form, or copy
 * the same prompt for the user's own Claude Code session. Shows the job log while it runs.
 */
export function ProposalActions({
  targetId,
  component,
  repoPath,
  onSettled,
}: {
  targetId: string;
  component: string;
  repoPath: string;
  onSettled: () => void;
}) {
  const { token } = useToken();
  const job = useProposalJob(targetId, component, onSettled);
  const copy = useCopyPrompt(targetId, component);
  return (
    <div className="field">
      <div className="actions">
        <button
          type="button"
          className="button button--quiet"
          disabled={token === null || job.busy}
          onClick={job.start}
        >
          {job.busy ? "Claude is reading the repo" : "Propose with Claude"}
        </button>
        <button type="button" className="button button--quiet" onClick={() => void copy.copy()}>
          Copy prompt
        </button>
        <button type="button" className="button button--quiet" onClick={() => void copy.toggle()}>
          {copy.shown ? "Hide prompt" : "Show prompt"}
        </button>
        {token === null && <span className="hint">Paste the token at the top to run Claude.</span>}
      </div>
      {copy.note !== null && <p className="hint">{copy.note}</p>}
      <PromptPanel copy={copy} component={component} repoPath={repoPath} />
      <JobLog line={job.line} events={job.events} />
    </div>
  );
}

function PromptPanel({
  copy,
  component,
  repoPath,
}: {
  copy: ReturnType<typeof useCopyPrompt>;
  component: string;
  repoPath: string;
}) {
  if (!copy.shown || copy.prompt === null) return null;
  return (
    <>
      <textarea
        className="textarea"
        aria-label={`Prompt to paste into Claude Code for ${component}`}
        value={copy.prompt}
        readOnly
        spellCheck={false}
      />
      <p className="hint">
        Copy the text above, paste it into Claude Code in {repoPath}, and paste the JSON it returns
        into the settings editor (Edit as JSON on the Build page).
      </p>
    </>
  );
}

function NoteList({ title, items }: { title: string; items: readonly string[] }) {
  return (
    <section>
      <h4>{title}</h4>
      {items.length === 0 ? (
        <p className="hint">None recorded.</p>
      ) : (
        <ul>
          {items.map((item, index) => (
            <li key={`${index}-${item}`}>{item}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** What Claude read, assumed and left open, kept in three separate lists. */
export function EnvelopeNoteLists({ notes }: { notes: EnvelopeNotes }) {
  return (
    <div className="record">
      <NoteList title="What Claude read" items={notes.observed} />
      <NoteList title="What Claude assumed" items={notes.assumptions} />
      <NoteList title="Open questions" items={notes.open_questions} />
    </div>
  );
}

/** The last proposal record: how the run went, what to do next, the notes and warnings. */
export function ProposalNotes({ record }: { record: ProposalRecord }) {
  const warnings = Object.entries(record.warnings);
  return (
    <div className="field">
      <p className="hint">
        Proposed by Claude: {proposalSummary(record)}. {proposalStatus(record)}
      </p>
      <EnvelopeNoteLists notes={record} />
      {warnings.length > 0 && (
        <ul className="list-plain hint">
          {warnings.map(([pointer, message]) => (
            <li key={pointer}>
              <code>{pointer}</code> {message}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Everything an editor shows about the last proposal: the record, a trust error, pasted notes. */
export function ProposalRecordBlock({
  record,
  error,
  notes,
}: {
  record: ProposalRecord | null;
  error: string | undefined;
  notes: EnvelopeNotes | null;
}) {
  return (
    <>
      {record !== null && <ProposalNotes record={record} />}
      {error !== undefined && <p className="notice notice--error">{error}</p>}
      {notes !== null && <EnvelopeNoteLists notes={notes} />}
    </>
  );
}
