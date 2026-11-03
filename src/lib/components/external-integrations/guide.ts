import {
  DEFAULT_REQUIRED_FIELDS,
  DEFAULT_STALE_AFTER_HOURS,
  type ExternalIntegrationsConfig,
} from "@/lib/components/external-integrations/config";
import type { Decision } from "@/lib/components/types";
import { slugFromRemote } from "@/lib/components/external-integrations/github";
import type { TargetConfig } from "@/lib/config/target-config";
import { allDefault } from "@/lib/components/proposal";
import type { Proposal } from "@/lib/components/types";

/** The decisions behind a bounded external fact, in the order to make them. */
export function decisions(): readonly Decision[] {
  return [
    {
      question: "Which question can the local checkout not answer?",
      why:
        "Every record starts with its question. If the checkout can answer it, the agent " +
        "should read files instead of asking GitHub.",
    },
    {
      question: "Which repo is the answer about?",
      why:
        "Identity first: the response's full_name must equal the slug before any field counts. " +
        "Pin the slug when the origin remote is not the repo you mean.",
      default: "derived from git remote get-url origin",
    },
    {
      question: "Which response fields must be present?",
      why: "A missing field is a blocked record, not a partial pass.",
      default: DEFAULT_REQUIRED_FIELDS.join(", "),
    },
    {
      question: "How old may an answer be before it is stale?",
      why: "A fact fetched last week is not current. The record carries its retrieval time.",
      default: `${DEFAULT_STALE_AFTER_HOURS} hours`,
    },
    {
      question: "Does reading the repo need your GitHub login?",
      why:
        "A private repo answers 404 to an unauthenticated request. With auth set to gh, the " +
        "fetch runs through the gh CLI's existing login; the studio never holds a token.",
      default: "none: one unauthenticated request, enough for a public repo",
    },
  ];
}

/** A complete example entry. */
function defaultSettings(): ExternalIntegrationsConfig {
  return {
    question: "Which branch does GitHub treat as default, and when was it last pushed?",
    requiredFields: [...DEFAULT_REQUIRED_FIELDS],
    staleAfterHours: DEFAULT_STALE_AFTER_HOURS,
  };
}

/** Proposes the example settings, pinning the slug when the origin remote names a GitHub repo. */
export function proposeSettings(cfg: TargetConfig): Proposal {
  const base = defaultSettings();
  const remote = cfg.detected?.originRemote;
  const slug = remote === null || remote === undefined ? undefined : slugFromRemote(remote);
  if (slug === undefined) return allDefault(base);
  const proposal = allDefault({ slug, ...base });
  proposal.sources["/slug"] = "detected";
  return proposal;
}
