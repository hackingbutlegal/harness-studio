import type { ProposeSpec } from "@/lib/components/types";
import { COMMAND_PATTERN } from "@/lib/settings-proposal/schema";

/** What a Claude run needs to propose one hook job from the repo. */
export const propose: ProposeSpec = {
  expert:
    "An engineer keeps control as the job unless the task asks for another, then reads the " +
    "scripts that deploy, publish, release or touch the database (package.json scripts, " +
    "Makefile, scripts/, CI) and writes a deny pattern for each command that must never run " +
    "from an agent session, on top of the defaults. Each pattern is a JavaScript regular " +
    "expression tested against the whole command text, written to match the spelling seen " +
    "in a file, with word boundaries so it does not deny harmless lookalikes. The probe " +
    "command must match one of the patterns and do nothing if the hook fails to deny it. For " +
    "enrich the context file is a short, current file that exists; for observe the log path " +
    "stays out of git; for handoff the directory is where the team keeps session notes, or " +
    "the default.",
  readingPlan: [
    "package.json deploy, publish, release and db scripts",
    "Makefile",
    "scripts/",
    ".github/workflows/*.yml",
    "README.md",
  ],
  fieldGuide: [
    "job: control (deny Bash commands matching a pattern), enrich (load a file at session " +
      "start), observe (log every tool call) or handoff (hold a session open until it wrote " +
      "<handoffDir>/<session_id>.md); exactly one, with only that job's fields.",
    "denyPatterns (control): 1 to 6 JavaScript regular expressions, each at most 80 " +
      "characters, tested against the whole Bash command; a match is denied. Omit to use the " +
      "defaults: sudo, rm with recursive and force flags, git push, curl piped to sh.",
    "probeCommand (control): a harmless command that matches one of the patterns, at most 40 " +
      "characters, plain argv without shell syntax; sudo true when omitted.",
    "contextFile (enrich): a file relative to the repo, at most 80 characters, no leading / " +
      "or ..; threads/index.md when omitted.",
    "logFile (observe): a JSON Lines path relative to the repo, at most 80 characters, under " +
      "a directory git ignores; .work/hooks/observed.jsonl when omitted.",
    "handoffDir (handoff): a directory relative to the repo, at most 80 characters, no leading " +
      "/ or ..; handoffs when omitted.",
  ],
  capsSentence:
    "at most 6 denyPatterns of 80 characters each; probeCommand at most 40; contextFile, " +
    "logFile and handoffDir at most 80.",
  caps: {
    "/denyPatterns": { maxItems: 6 },
    "/denyPatterns/*": { maxLength: 80 },
    "/probeCommand": { maxLength: 40, pattern: COMMAND_PATTERN },
    "/contextFile": { maxLength: 80 },
    "/logFile": { maxLength: 80 },
    "/handoffDir": { maxLength: 80 },
  },
  codeGraphConcepts: ["deployment or release script", "database migration"],
  crossChecks: ["path-exists", "probe-matches-pattern"],
};
