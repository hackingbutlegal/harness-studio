/**
 * Reads the stored proposal record for one component, trusting it only when its sha256
 * matches the hash the app stored when it wrote the file.
 */
import type { HandlerDeps } from "@/lib/api/handlers";
import type { ComponentName } from "@/lib/components/registry";
import type { TargetConfig } from "@/lib/config/target-config";
import { sha256 } from "@/lib/generation/apply";
import {
  hashKey,
  proposalRecordSchema,
  recordFile,
  type ProposalRecord,
} from "@/lib/settings-proposal/record";

type ReadDeps = Pick<HandlerDeps, "assertNoSymlinkParts" | "readRepoFile" | "readResultHashes">;

export interface StoredProposal {
  record: ProposalRecord | null;
  /** Why a file on disk was not trusted, when one was not. */
  error?: string;
}

export const UNVERIFIED_PROPOSAL =
  "the proposal file was not written by this app, or changed after it was; propose again";

/**
 * Returns the verified record, or null when there is none. A file that is present but
 * unverified or malformed yields null plus the reason, so the form is never prefilled from
 * a file the app did not write.
 */
export async function readProposalRecord(
  deps: ReadDeps,
  cfg: TargetConfig,
  name: ComponentName,
): Promise<StoredProposal> {
  try {
    const rel = recordFile(name);
    await deps.assertNoSymlinkParts(cfg.studioPath, rel);
    const text = await deps.readRepoFile(cfg.studioPath, rel);
    if (text === null) return { record: null };
    const hashes = await deps.readResultHashes(cfg.id);
    if (hashes[hashKey(name)] !== sha256(text)) return { record: null, error: UNVERIFIED_PROPOSAL };
    const parsed = proposalRecordSchema.safeParse(JSON.parse(text));
    if (!parsed.success) return { record: null, error: `the proposal file is invalid: ${rel}` };
    return { record: parsed.data };
  } catch (error) {
    return { record: null, error: error instanceof Error ? error.message : String(error) };
  }
}
