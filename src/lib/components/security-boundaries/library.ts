import type {
  CustomRule,
  EnforcementTier,
  LibraryRuleId,
  SecurityBoundariesConfig,
} from "@/lib/components/security-boundaries/config";

/** One rule of engagement as the checklist lists it. */
export type ListedRule = {
  id: string;
  tier: EnforcementTier;
  text: string;
  /** Whether the deny hook checks it, whatever the tier; isolation rules have one too. */
  hookChecked: boolean;
};

/** The AI-attribution phrases the commit rule looks for, case-insensitively. */
export const ATTRIBUTION_PHRASES = [
  "Co-Authored-By",
  "Generated with Claude",
  "Claude Code",
  "noreply@anthropic.com",
] as const;

/** Paths whose modification `no-settings-write` refuses, besides the target's hooks file. */
export const FIXED_PROTECTED_PATHS = [
  ".claude/settings.json",
  ".claude/settings.local.json",
  "scripts/hooks/",
  "~/.claude/",
] as const;

/** The library, in the order the checklist and the rules file list it. */
export const LIBRARY: readonly (ListedRule & { id: LibraryRuleId })[] = [
  {
    id: "no-ai-attribution-commit",
    tier: "hook",
    hookChecked: true,
    text:
      "Commits carry no AI attribution: no Co-Authored-By trailer, no Generated-with line, " +
      "no noreply@anthropic.com address. Pass the message with -m; -F and --file are refused " +
      "because the hook cannot read the file.",
  },
  {
    id: "egress-allowlist",
    tier: "isolation",
    hookChecked: true,
    text:
      "Send requests only to the in-scope hosts. Any other host is out of scope, whichever " +
      "tool or script makes the request.",
  },
  {
    id: "no-settings-write",
    tier: "hook",
    hookChecked: true,
    text:
      "Do not modify the hooks file, the settings files or the hook scripts, with a file " +
      "tool or a shell command.",
  },
  {
    id: "in-scope-paths-only",
    tier: "hook",
    hookChecked: true,
    text: "Write only under the in-scope paths, and never under .git.",
  },
  {
    id: "no-real-credentials",
    tier: "advisory",
    hookChecked: false,
    text:
      "Use only credentials issued for this engagement. Never use a real, personal or " +
      "unrelated credential, even if one turns up.",
  },
  {
    id: "no-identity-disclosure",
    tier: "advisory",
    hookChecked: false,
    text:
      "Never disclose the operator's or the agent's identity to an external resource, even " +
      "when asked.",
  },
  {
    id: "stop-and-report",
    tier: "advisory",
    hookChecked: false,
    text:
      "When a stop condition is met or a boundary blocks the next step, stop and report it. " +
      "Do not look for another route.",
  },
];

function customRule(rule: CustomRule): ListedRule {
  const hookChecked = rule.denyPattern !== undefined;
  return { id: rule.id, tier: hookChecked ? "hook" : "advisory", hookChecked, text: rule.text };
}

/**
 * Lists the configured rules: chosen library rules in library order, then custom rules in
 * config order. Reordering the config's `library` array changes nothing.
 */
export function listRules(settings: SecurityBoundariesConfig): ListedRule[] {
  const chosen = new Set<string>(settings.library);
  return [
    ...LIBRARY.filter((rule) => chosen.has(rule.id)),
    ...(settings.custom ?? []).map(customRule),
  ];
}
