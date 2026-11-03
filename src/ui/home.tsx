"use client";

import Link from "next/link";
import { useCallback, useState } from "react";

import type { TargetListItem } from "@/lib/api/views";
import { api, errorText } from "@/ui/api";
import { Onboard } from "@/ui/onboard";
import { Skeleton } from "@/ui/skeleton";
import { configErrorText } from "@/ui/target-list";
import { useToken } from "@/ui/token-context";
import { useLoad } from "@/ui/use-load";

/** Why a stored config cannot be used, and what to do about it. */
function ConfigError({ id, error }: { id: string; error: string }) {
  const text = configErrorText(id, error);
  return (
    <>
      <strong>Config unreadable:</strong> {text.summary}
      <br />
      <span className="hint">{text.hint}</span>
    </>
  );
}

/**
 * Forgets a stored target after an inline confirmation. Only the app's own files go; the
 * studio folder stays on disk, and the row says so before the second click.
 */
function RemoveTarget({ item, onRemoved }: { item: TargetListItem; onRemoved: () => void }) {
  const { token } = useToken();
  const [asked, setAsked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remove = async () => {
    if (token === null) return;
    setBusy(true);
    setError(null);
    try {
      const result = await api.removeTarget(token, item.id);
      if ("refused" in result) setError(result.reason);
      else onRemoved();
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(false);
    }
  };
  if (!asked) {
    return (
      <button
        type="button"
        className="button button--quiet"
        disabled={token === null}
        title={token === null ? "Paste the token at the top to remove a target" : undefined}
        onClick={() => setAsked(true)}
      >
        Remove
      </button>
    );
  }
  return (
    <div className="field">
      <p className="hint">
        Forget {item.id}? Its stored settings and check results go.
        {item.studioPath !== undefined && (
          <>
            {" "}
            The studio folder <span className="mono">{item.studioPath}</span> stays on disk.
          </>
        )}
      </p>
      <div className="actions">
        <button type="button" className="button button--danger" disabled={busy} onClick={remove}>
          {busy ? "Removing" : "Remove target"}
        </button>
        <button
          type="button"
          className="button button--quiet"
          disabled={busy}
          onClick={() => setAsked(false)}
        >
          Keep
        </button>
      </div>
      {error !== null && <p className="notice notice--error">{error}</p>}
    </div>
  );
}

function TargetRow({ item, onRemoved }: { item: TargetListItem; onRemoved: () => void }) {
  return (
    <tr>
      <td>
        <Link href={`/targets/${encodeURIComponent(item.id)}`}>{item.label ?? item.id}</Link>
      </td>
      <td className="mono">
        {item.repoPath ?? "-"}
        {item.studioPath !== undefined && (
          <>
            <br />
            <span className="hint">studio: {item.studioPath}</span>
          </>
        )}
      </td>
      <td>
        {item.error === undefined ? (
          (item.task ?? "-")
        ) : (
          <ConfigError id={item.id} error={item.error} />
        )}
      </td>
      <td className="register__actions">
        <RemoveTarget item={item} onRemoved={onRemoved} />
      </td>
    </tr>
  );
}

function TargetList({ targets, onRemoved }: { targets: TargetListItem[]; onRemoved: () => void }) {
  if (targets.length === 0) {
    return <p>No targets yet. Onboard a repo below to add the first one.</p>;
  }
  return (
    <div className="scroll-x">
      <table className="register">
        <thead>
          <tr>
            <th scope="col">Target</th>
            <th scope="col">Repo</th>
            <th scope="col">Task</th>
            <th scope="col">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {targets.map((item) => (
            <TargetRow key={item.id} item={item} onRemoved={onRemoved} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The start page: stored targets and the onboarding form. */
export function Home() {
  const fetchTargets = useCallback(() => api.targets(), []);
  const [targets, reload] = useLoad(fetchTargets);
  return (
    <>
      <section className="field hero">
        <h1>Targets</h1>
        <p className="lead">
          Generate harness files for a target repo into a studio folder next to it, review every
          change as a diff before it is written, then run live checks that report what they
          observed. The repo itself is only read.
        </p>
      </section>
      <section className="sheet" aria-label="Stored targets">
        {targets.status === "loading" && <Skeleton label="Loading targets" />}
        {targets.status === "error" && (
          <p className="notice notice--error">Could not list targets: {targets.message}</p>
        )}
        {targets.status === "ready" && <TargetList targets={targets.data} onRemoved={reload} />}
      </section>
      <Onboard />
    </>
  );
}
