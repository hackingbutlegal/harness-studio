import type { ProposalRecord } from "@/lib/settings-proposal/record";

/** One line on how the proposal run went: model, cost, tool calls, outcome. */
export function proposalSummary(record: ProposalRecord): string {
  const { run } = record;
  const cost = run.cost_usd === null ? "cost unknown" : `$${run.cost_usd.toFixed(2)}`;
  const turns = run.turns === null ? "" : `, ${run.turns} turns`;
  const models = run.models.length > 0 ? run.models.join(", ") : run.model;
  return `${models}, ${cost}${turns}, ${run.outcome}`;
}

/** The proposed settings as editor text; empty when the run returned none. */
export function proposalText(record: ProposalRecord): string {
  if (record.settings === undefined || record.settings === null) return "";
  return JSON.stringify(record.settings, null, 2);
}

/** What the user must do next with this record, in one sentence. */
export function proposalStatus(record: ProposalRecord): string {
  if (record.origin === "none")
    return `Claude did not return settings: ${record.note ?? record.run.outcome}.`;
  const errors = Object.keys(record.errors).length;
  if (errors > 0) {
    return `${errors} field${errors === 1 ? " needs" : "s need"} attention before saving.`;
  }
  const warnings = Object.keys(record.warnings).length;
  const warn = warnings > 0 ? ` ${warnings} warning${warnings === 1 ? "" : "s"} to review.` : "";
  return `Proposal filled in; nothing is saved until you press Save settings.${warn}`;
}
