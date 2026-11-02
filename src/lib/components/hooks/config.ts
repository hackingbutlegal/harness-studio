import { z } from "zod";

const probeCommand = z.string().min(1);

const regexText = z
  .string()
  .min(1)
  .superRefine((pattern, ctx) => {
    try {
      new RegExp(pattern);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      ctx.addIssue({ code: "custom", message: `not a valid regular expression: ${message}` });
    }
  });

const repoRelativePath = z
  .string()
  .min(1)
  .superRefine((path, ctx) => {
    const escapes = path.startsWith("/") || path.split("/").includes("..");
    if (escapes || /[\0\n\r]/.test(path)) {
      ctx.addIssue({
        code: "custom",
        message: "must be a repo-relative path without .. segments, newlines or a leading /",
      });
    }
  });

/**
 * `rm` with a recursive flag and a force flag anywhere in the same command segment, in either
 * order, as short flags (`-rf`, `-fr`, `-Rf`, `-r -f`) or long ones (`--recursive --force`).
 */
const RM_RECURSIVE_FORCE =
  String.raw`\brm(?=\s)(?=[^;&|\n]*(?:\s-[a-zA-Z]*[rR]|\s--recursive\b))` +
  String.raw`(?=[^;&|\n]*(?:\s-[a-zA-Z]*f|\s--force\b))`;

/** `git push`, including options before the subcommand such as `git -C <dir> push`. */
const GIT_PUSH =
  String.raw`\bgit\s+(?:(?:-[cC]|--git-dir|--work-tree|--namespace)\s+\S+\s+|-\S+\s+)*` +
  String.raw`push\b`;

/** Patterns the control hook denies when no `denyPatterns` are configured. */
export const DEFAULT_DENY_PATTERNS = [
  String.raw`\bsudo\b`,
  RM_RECURSIVE_FORCE,
  GIT_PUSH,
  String.raw`\bcurl\b[^|]*\|\s*(ba|z)?sh\b`,
] as const;

/** The harmless command the live check asks the agent to run; the hook must deny it. */
export const DEFAULT_PROBE_COMMAND = "sudo true";

/** The file the enrich hook loads at session start when `contextFile` is omitted. */
export const DEFAULT_CONTEXT_FILE = "threads/index.md";

/** Relative to the repo: where the observe hook appends events when `logFile` is omitted. */
export const DEFAULT_OBSERVE_LOG = ".work/hooks/observed.jsonl";

/** Relative to the repo: where the handoff hook expects `<session_id>.md` when `handoffDir` is omitted. */
export const DEFAULT_HANDOFF_DIR = "handoffs";

/**
 * App-owned settings for Hooks: the user picks one job. `control` denies Bash commands that
 * match a pattern (exit 2, reason on stderr); `enrich` loads a file into context at session
 * start; `observe` appends every tool event to a log; `handoff` keeps a session from ending
 * until it has written a handoff file. Telemetry owns the ledger, so the default job is
 * `control`.
 */
export const hooksConfigSchema = z.discriminatedUnion("job", [
  z
    .object({
      job: z.literal("control"),
      /** Regular expressions tested against the Bash command; a match is denied. */
      denyPatterns: z.array(regexText).min(1).optional(),
      /** A harmless command that must match a deny pattern; the live check asks for it. */
      probeCommand: probeCommand.optional(),
    })
    .strict(),
  z
    .object({
      job: z.literal("enrich"),
      /** Repo-relative file whose content the SessionStart hook adds to context. */
      contextFile: repoRelativePath.optional(),
    })
    .strict(),
  z
    .object({
      job: z.literal("observe"),
      /** Repo-relative JSON Lines file the PostToolUse hook appends to. */
      logFile: repoRelativePath.optional(),
    })
    .strict(),
  z
    .object({
      job: z.literal("handoff"),
      /** Repo-relative directory where the Stop hook expects `<session_id>.md` before it allows the stop. */
      handoffDir: repoRelativePath.optional(),
    })
    .strict(),
]);

export type HooksConfig = z.infer<typeof hooksConfigSchema>;

/** A complete example entry, shown when the config is missing. */
export const EXAMPLE_CONFIG: HooksConfig = {
  job: "control",
  denyPatterns: [...DEFAULT_DENY_PATTERNS],
  probeCommand: DEFAULT_PROBE_COMMAND,
};
