import { BadRequestError } from "@/lib/api/errors";
import {
  DEFAULT_AUTH,
  DEFAULT_REQUIRED_FIELDS,
  DEFAULT_STALE_AFTER_HOURS,
  type Auth,
} from "@/lib/components/external-integrations/config";
import type { TargetConfig } from "@/lib/config/target-config";

export const NAME = "external-integrations";

/** The component's config with defaults applied; `requiredFields` excludes `full_name`. */
export type Settings = {
  question: string;
  slug: string | undefined;
  requiredFields: string[];
  staleAfterHours: number;
  auth: Auth;
};

const EXAMPLE = JSON.stringify({
  components: {
    [NAME]: {
      question: "Which branch does GitHub treat as default, and when was it last pushed?",
      requiredFields: [...DEFAULT_REQUIRED_FIELDS],
      staleAfterHours: DEFAULT_STALE_AFTER_HOURS,
    },
  },
});

/**
 * Reads the component's settings from the app-owned config.
 *
 * Returns:
 *   The settings with defaults applied, or `undefined` when the config has no entry.
 *   `requiredFields` keeps its configured order without duplicates or `full_name`,
 *   which is always required.
 */
export function readSettings(cfg: TargetConfig): Settings | undefined {
  const entry = cfg.components?.[NAME];
  if (entry === undefined) return undefined;
  const fields = entry.requiredFields ?? [...DEFAULT_REQUIRED_FIELDS];
  return {
    question: entry.question,
    slug: entry.slug,
    requiredFields: [...new Set(fields)].filter((field) => field !== "full_name"),
    staleAfterHours: entry.staleAfterHours ?? DEFAULT_STALE_AFTER_HOURS,
    auth: entry.auth ?? DEFAULT_AUTH,
  };
}

/** The message for a config without this component's entry, with an example to copy. */
export function missingConfigMessage(cfg: TargetConfig): string {
  return (
    `${NAME}: target "${cfg.id}" has no components["${NAME}"] config; add one with at ` +
    `least the question the checkout cannot answer, for example ${EXAMPLE}`
  );
}

/**
 * Reads the component's settings, refusing a config without them.
 *
 * Throws:
 *   BadRequestError naming the target and showing an example config.
 */
export function requireSettings(cfg: TargetConfig): Settings {
  const settings = readSettings(cfg);
  if (settings === undefined) throw new BadRequestError(missingConfigMessage(cfg));
  return settings;
}
