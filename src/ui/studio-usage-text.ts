/** Text for the studio folder: what each usage mode means and the command that uses it. */
import { USAGE_SUMMARY, type UsageMode } from "@/lib/config/studio";

/** One usage mode as the UI names and explains it. */
export interface UsageOption {
  mode: UsageMode;
  label: string;
  summary: string;
  /** Plain consequences of the mode, one sentence each. */
  implications: string[];
}

export const USAGE_OPTIONS: readonly UsageOption[] = [
  {
    mode: "run-from-studio",
    label: "Run Claude Code from the studio folder",
    summary: USAGE_SUMMARY["run-from-studio"],
    implications: [
      "You start Claude Code in the studio folder with the repo added as a directory.",
      "CLAUDE.md, hooks and skills load from the studio folder; the repo stays untouched.",
      "Live checks prove exactly that setup.",
    ],
  },
  {
    mode: "copy-into-repo",
    label: "Copy approved files into the repo yourself",
    summary: USAGE_SUMMARY["copy-into-repo"],
    implications: [
      "You copy the files you approve into the repo; the app never writes there.",
      "Live checks prove the studio copy; the copy in the repo is unverified.",
      "Copy again after every change, or the repo falls behind what was checked.",
    ],
  },
];

/** The option for a mode. */
export function usageOption(mode: UsageMode): UsageOption {
  const found = USAGE_OPTIONS.find((option) => option.mode === mode);
  if (found === undefined) throw new Error(`unknown usage mode ${mode}`);
  return found;
}

const SAFE_WORD = /^[A-Za-z0-9_./~:@%+=,-]+$/;

/** Quotes a path for a POSIX shell when it holds anything outside a plain word. */
export function shellWord(path: string): string {
  if (SAFE_WORD.test(path)) return path;
  return `'${path.replaceAll("'", String.raw`'\''`)}'`;
}

/** The command that starts Claude Code in the studio folder with the repo added. */
export function runFromStudioCommand(studioPath: string, repoPath: string): string {
  return `cd ${shellWord(studioPath)} && claude --add-dir ${shellWord(repoPath)}`;
}

/** The rsync line that copies the studio folder into the repo, leaving the app's state behind. */
export function copyIntoRepoCommand(studioPath: string, repoPath: string): string {
  return (
    `rsync -a --exclude .work --exclude .code-graph ` +
    `${shellWord(`${studioPath}/`)} ${shellWord(`${repoPath}/`)}`
  );
}

/** The one next step for a mode: the command to run and the warning that goes with it. */
export function nextStep(
  mode: UsageMode,
  studioPath: string,
  repoPath: string,
): { lead: string; command: string; warning: string | null } {
  if (mode === "run-from-studio") {
    return {
      lead: "Start Claude Code with the harness loaded:",
      command: runFromStudioCommand(studioPath, repoPath),
      warning: null,
    };
  }
  return {
    lead: "Copy the files you approve into the repo, then run Claude Code there:",
    command: copyIntoRepoCommand(studioPath, repoPath),
    warning:
      "The app does not verify the copied files. Every check proves the studio folder; copy " +
      "again after each change.",
  };
}
