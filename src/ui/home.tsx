"use client";

import Link from "next/link";
import { useCallback } from "react";

import type { TargetListItem } from "@/lib/api/views";
import { api } from "@/ui/api";
import { Onboard } from "@/ui/onboard";
import { Skeleton } from "@/ui/skeleton";
import { useLoad } from "@/ui/use-load";

function TargetRow({ item }: { item: TargetListItem }) {
  return (
    <tr>
      <td>
        <Link href={`/targets/${encodeURIComponent(item.id)}`}>{item.label ?? item.id}</Link>
      </td>
      <td className="mono">{item.repoPath ?? "-"}</td>
      <td>{item.error === undefined ? (item.task ?? "-") : `Config unreadable: ${item.error}`}</td>
    </tr>
  );
}

function TargetList({ targets }: { targets: TargetListItem[] }) {
  if (targets.length === 0) {
    return <p>No targets yet. Point the studio at a repo below to make the first one.</p>;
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
        <p>
          Generate harness files into a target repo, review every change as a diff before it is
          written, then run live checks that report what they observed.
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
