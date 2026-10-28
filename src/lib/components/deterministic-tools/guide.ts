import {
  EXAMPLE_CONFIG,
  type DeterministicToolsConfig,
} from "@/lib/components/deterministic-tools/config";
import type { Decision } from "@/lib/components/types";
import { allDefault } from "@/lib/components/proposal";
import type { Proposal } from "@/lib/components/types";

/** The decisions behind a deterministic scan, in the order to make them. */
export function decisions(): readonly Decision[] {
  return [
    {
      question: "Which concrete inventory question should the scan answer?",
      why:
        "A Semgrep rule answers one question reproducibly, such as where one API is called. " +
        "A match is an item in an inventory, never a finding.",
    },
    {
      question: "Which patterns, in which languages, define a match?",
      why: "The rule is the tool. Patterns are combined with pattern-either.",
    },
    {
      question: "Which paths and file extensions must be covered?",
      why:
        "Coverage is enumerate-expected-files versus scanned-files. A test helper the scanner " +
        "skipped is the gap this check exists to catch.",
    },
    {
      question: "What must match, and what must not?",
      why:
        "The regression cases keep the rule honest across edits: one snippet it must flag, one " +
        "it must leave alone.",
    },
  ];
}

/** A complete example entry: a C# Process.Start and raw SQL inventory. */
function defaultSettings(): DeterministicToolsConfig {
  return structuredClone(EXAMPLE_CONFIG);
}

/** Proposes the example settings, all from defaults. */
export function proposeSettings(): Proposal {
  return allDefault(defaultSettings());
}
