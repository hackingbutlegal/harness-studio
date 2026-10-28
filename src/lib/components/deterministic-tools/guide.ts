import { lstatSync } from "node:fs";
import { join } from "node:path";

import {
  EXAMPLE_CONFIG,
  type DeterministicToolsConfig,
} from "@/lib/components/deterministic-tools/config";
import { templateFor } from "@/lib/components/deterministic-tools/rule-library";
import type { Decision } from "@/lib/components/types";
import type { TargetConfig } from "@/lib/config/target-config";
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

const SOURCE_DIRECTORIES = ["src", "lib", "app"] as const;

function isRealDirectory(path: string): boolean {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** The first of `src`, `lib` and `app` that is a directory in the repo, if any. */
function sourceDirectory(repoPath: string): string | undefined {
  return SOURCE_DIRECTORIES.find((name) => isRealDirectory(join(repoPath, name)));
}

/**
 * Proposes the rule library's template for the first detected language that has one, scanning
 * the first of `src`, `lib` and `app` that exists (else the whole repo). The language, the
 * extensions and a found directory are tagged `detected`. Without a template the C# example
 * is proposed, all `default`.
 */
export function proposeSettings(cfg: TargetConfig): Proposal {
  const template = templateFor(cfg.detected?.languages ?? []);
  if (template === undefined) return allDefault(defaultSettings());
  const directory = sourceDirectory(cfg.repoPath);
  const path = directory ?? ".";
  const proposal = allDefault({
    question: template.question.replace("{path}", path === "." ? "the repo" : `${path}/`),
    rule: {
      id: template.id,
      languages: [template.semgrepLanguage],
      patterns: template.patterns,
      message: template.message,
    },
    paths: [path],
    extensions: template.extensions,
    shouldMatch: template.shouldMatch,
    shouldNotMatch: template.shouldNotMatch,
  });
  proposal.sources["/rule/languages/0"] = "detected";
  template.extensions.forEach((_extension, index) => {
    proposal.sources[`/extensions/${index}`] = "detected";
  });
  if (directory !== undefined) proposal.sources["/paths/0"] = "detected";
  return proposal;
}
