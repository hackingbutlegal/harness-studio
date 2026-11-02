import {
  DEFAULT_CONTEXT_FILE,
  DEFAULT_DENY_PATTERNS,
  DEFAULT_HANDOFF_DIR,
  DEFAULT_OBSERVE_LOG,
  DEFAULT_PROBE_COMMAND,
  EXAMPLE_CONFIG,
  type HooksConfig,
} from "@/lib/components/hooks/config";
import type { Decision } from "@/lib/components/types";
import { allDefault } from "@/lib/components/proposal";
import type { Proposal } from "@/lib/components/types";

/** The decisions behind a hook, in the order to make them. */
export function decisions(): readonly Decision[] {
  return [
    {
      question: "Which one job should the hook do?",
      why:
        "A hook is deterministic where instructions are advice. Control denies a command, " +
        "enrich loads context at session start, observe records every tool call, handoff holds " +
        "a session open until it has written its handoff. One job keeps the live check able to " +
        "prove it.",
      options: ["control", "enrich", "observe", "handoff"],
      default: "control",
    },
    {
      question: "Control: which Bash commands are denied?",
      why:
        "Each pattern is a regular expression tested against the whole command. A deny list is " +
        "a floor, not a sandbox: it misses what it does not name, and it reads only the command " +
        "text, so an encoded command or one wrapped in an interpreter (base64 piped to sh, " +
        "python -c, a script file) gets through.",
      default: DEFAULT_DENY_PATTERNS.join("  "),
    },
    {
      question: "Control: which harmless command does the live check ask for?",
      why: "It must match a deny pattern and do no harm if the hook fails to deny it.",
      default: DEFAULT_PROBE_COMMAND,
    },
    {
      question: "Enrich: which file is loaded at session start?",
      why: "Its content is added to every session's context, so keep it short and current.",
      default: DEFAULT_CONTEXT_FILE,
    },
    {
      question: "Observe: where is the event log written?",
      why: "One JSON line per tool call. It can hold command details, so keep it out of git.",
      default: DEFAULT_OBSERVE_LOG,
    },
    {
      question: "Handoff: which directory holds the per-session handoff files?",
      why:
        "The Stop hook blocks the first stop of a turn until <dir>/<session_id>.md exists, and " +
        "the next session reads the newest file there before starting. One file per session " +
        "means a check or a stray run never overwrites a real handoff.",
      default: DEFAULT_HANDOFF_DIR,
    },
  ];
}

/** A complete example entry. */
function defaultSettings(): HooksConfig {
  return EXAMPLE_CONFIG;
}

/** Proposes the example settings, all from defaults. */
export function proposeSettings(): Proposal {
  return allDefault(defaultSettings());
}
