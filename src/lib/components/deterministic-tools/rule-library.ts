/**
 * A starting Semgrep inventory rule for one language, with the two regression snippets the
 * check needs. The rule inventories risky calls for review; a match is never a finding.
 */
export type RuleTemplate = {
  /** Language name as detection spells it, for example `TypeScript`. */
  language: string;
  /** Rule id, lowercase letters, digits and `-`. */
  id: string;
  /** The inventory question; `{path}` stands for the scan root. */
  question: string;
  /** Semgrep's name for the language, for example `ts`. */
  semgrepLanguage: string;
  /** Semgrep patterns, combined as `pattern-either`. */
  patterns: string[];
  /** The message shown on each match. */
  message: string;
  /** Code the rule must match. */
  shouldMatch: string;
  /** Code the rule must not match. */
  shouldNotMatch: string;
  /** Extensions of the files the scan must cover. */
  extensions: string[];
};

const NODE_PATTERNS = [
  "child_process.exec(...)",
  "child_process.execSync(...)",
  "exec(...)",
  "execSync(...)",
  "eval(...)",
];

const NODE_MESSAGE = "Shell execution or eval; it needs review and is not a finding";

export const RULE_TEMPLATES: readonly RuleTemplate[] = [
  {
    language: "TypeScript",
    id: "shell-exec-and-eval",
    question: "Where does {path} run a shell command or call eval?",
    semgrepLanguage: "ts",
    patterns: NODE_PATTERNS,
    message: NODE_MESSAGE,
    shouldMatch: [
      'import { execSync } from "node:child_process";',
      "export function run(name: string): void { execSync(`ls ${name}`); }",
    ].join("\n"),
    shouldNotMatch: 'export const label: string = "execSync";',
    extensions: [".ts", ".tsx"],
  },
  {
    language: "JavaScript",
    id: "shell-exec-and-eval",
    question: "Where does {path} run a shell command or call eval?",
    semgrepLanguage: "js",
    patterns: NODE_PATTERNS,
    message: NODE_MESSAGE,
    shouldMatch: [
      'const { execSync } = require("node:child_process");',
      "function run(name) { execSync(`ls ${name}`); }",
    ].join("\n"),
    shouldNotMatch: 'const label = "execSync";',
    extensions: [".js", ".mjs", ".cjs"],
  },
  {
    language: "Python",
    id: "shell-true-and-eval",
    question: "Where does {path} run a subprocess through a shell or call eval?",
    semgrepLanguage: "python",
    patterns: ["subprocess.$FUNC(..., shell=True, ...)", "eval(...)"],
    message: "Shell subprocess or eval; it needs review and is not a finding",
    shouldMatch: [
      "import subprocess",
      "def run(name):",
      "    subprocess.run(name, shell=True)",
    ].join("\n"),
    shouldNotMatch: ["import subprocess", 'subprocess.run(["ls", "-l"])'].join("\n"),
    extensions: [".py"],
  },
  {
    language: "C#",
    id: "process-and-raw-sql",
    question: "Where does {path} call Process.Start, FromSqlRaw or ExecuteSqlRaw?",
    semgrepLanguage: "csharp",
    patterns: ["Process.Start(...)", "$CTX.FromSqlRaw(...)", "$CTX.ExecuteSqlRaw(...)"],
    message: "Process.Start or raw SQL call; it needs review and is not a finding",
    shouldMatch: [
      "using System.Diagnostics;",
      'class Example { void Run() { Process.Start("ls"); } }',
    ].join("\n"),
    shouldNotMatch: 'class Example { void Run() { var name = "Process.Start"; } }',
    extensions: [".cs"],
  },
  {
    language: "Go",
    id: "exec-command-concatenation",
    question: "Where does {path} build an exec.Command argument by joining strings?",
    semgrepLanguage: "go",
    patterns: ["exec.Command(..., $A + $B, ...)"],
    message: "exec.Command with a concatenated argument; it needs review and is not a finding",
    shouldMatch: [
      "package main",
      'import "os/exec"',
      'func run(name string) { exec.Command("sh", "-c", "echo "+name) }',
    ].join("\n"),
    shouldNotMatch: [
      "package main",
      'import "os/exec"',
      'func run() { exec.Command("ls", "-l") }',
    ].join("\n"),
    extensions: [".go"],
  },
];

/** Returns the template for the first language in `languages` that has one. */
export function templateFor(languages: string[]): RuleTemplate | undefined {
  for (const language of languages) {
    const template = RULE_TEMPLATES.find((candidate) => candidate.language === language);
    if (template !== undefined) return template;
  }
  return undefined;
}
