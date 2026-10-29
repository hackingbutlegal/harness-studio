"use client";

import Link from "next/link";
import { useCallback } from "react";

import type { TargetListItem } from "@/lib/api/views";
import { api } from "@/ui/api";
import { Onboard } from "@/ui/onboard";
import { Skeleton } from "@/ui/skeleton";
import { configErrorText } from "@/ui/target-list";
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

function TargetRow({ item }: { item: TargetListItem }) {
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
    </tr>
  );
}

function TargetList({ targets }: { targets: TargetListItem[] }) {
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
          </tr>
        </thead>
        <tbody>
          {targets.map((item) => (
            <TargetRow key={item.id} item={item} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The start page: stored targets and the onboarding form. */
export function Home() {
  const fetchTargets = useCallback(() => api.targets(), []);
  const [targets] = useLoad(fetchTargets);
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
        {targets.status === "ready" && <TargetList targets={targets.data} />}
      </section>
      <Onboard />
    </>
  );
}
