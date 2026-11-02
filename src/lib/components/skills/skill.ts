import { SKILL_NAME } from "@/lib/components/skills/config";

/** Repo-relative path of the generated skill. */
export const SKILL_PATH = `.claude/skills/${SKILL_NAME}/SKILL.md`;

/**
 * The frontmatter description: when to use the skill, with the key use case first, because
 * the description is all the agent reads before loading and Claude Code cuts a listing entry
 * at `LISTING_ENTRY_CHARS`.
 */
export const DESCRIPTION =
  "Use when a suspected finding, such as a possible vulnerability or defect, needs to be " +
  "packaged for independent manual review. Collects the tested versions, source paths, " +
  "hypothesis, evidence for and against, assumptions and open questions into a handoff " +
  "bundle (handoff.md plus copies of the evidence in a tar.gz) that a human can inspect " +
  "without this session. Nothing is sent or published.";

const PROCEDURE = [
  "# Handoff bundle",
  "",
  "Package one suspected finding so a person can judge it without this session. This is a",
  "procedure, not a capability: you gather and write with the tools you already have. You",
  "send nothing and publish nothing; a human reviews the bundle and decides what to do.",
  "",
  "Scope: one finding per bundle. If the evidence covers independent findings, make one",
  "bundle for each.",
  "",
  "## 1. Gather",
  "",
  "Collect only what you can read or run now, and record where each item came from.",
  "",
  "- Tested versions: the exact version or release and the `target_revision` (for example",
  "  `git rev-parse HEAD`) you tested. Do not invent affected versions, patched versions or",
  "  ranges; if you did not test it, write that it is untested.",
  "- Source paths and callers: the files and line ranges of the code in question and the",
  "  callers that reach it. Read whole functions, not excerpts.",
  "- The hypothesis: what is claimed, who can do what to whom, and under which conditions.",
  "- Test conditions: configuration, inputs, and the one-variable control you ran, with the",
  "  actual outcomes.",
  "- Evidence for and against: each item with the path of its record (a log, an output, a",
  "  saved response). Include what weakens the claim and the likely objection.",
  "- Assumptions: everything you took as given and did not check.",
  "- Unresolved questions: what is still unanswered and the next step that would answer it.",
  "- Agreements: any coordination window, credit or CVE stance. Do not invent agreements;",
  "  if none were supplied, write that none were.",
  "",
  "Keep three things apart in everything you write: observed facts, inferences, and",
  "unanswered questions. Label each statement as one of them.",
  "",
  "## 2. Rate readiness",
  "",
  "Pick one level and give the reason in one sentence.",
  "",
  "- high: the mechanism and callers, a reproduction with a control, reachability and impact",
  "  are all established.",
  "- medium: the reproduction is solid and only a nonmaterial inference remains; state it.",
  "- blocked: a missing answer could change the claim. Write the question and the next step.",
  "",
  "A blocked or refuted result is still a result; bundle it with that label.",
  "",
  "## 3. Write the bundle",
  "",
  "Choose a `<slug>` of lowercase letters, digits and hyphens that names the finding. Then:",
  "",
  "1. Create `.work/handoff/<slug>/`.",
  "2. Write `.work/handoff/<slug>/handoff.md` with these sections in order: Finding, Readiness,",
  "   Tested versions, Source paths and callers, Hypothesis and test conditions, Evidence for,",
  "   Evidence against, Assumptions, Unresolved questions, Agreements. Under each, separate",
  "   Observed, Inferred and Unanswered.",
  "3. Copy every record that `handoff.md` cites into `.work/handoff/<slug>/evidence/` and cite",
  "   the copied path. Review the copies for secrets and personal data and redact or leave",
  "   them out, saying so in `handoff.md`.",
  "4. Run `tar -czf .work/handoff/<slug>.tar.gz -C .work/handoff <slug>`.",
  "5. List the archive with `tar -tzf .work/handoff/<slug>.tar.gz` and check that `handoff.md`",
  "   and each cited record are in it.",
  "",
  "## 4. Report",
  "",
  "Reply with the archive path, the readiness level and its reason, and the open questions.",
  "State plainly that nothing was sent or published and that a human judges and sends.",
].join("\n");

/** Renders the skill file: spec frontmatter and the handoff-bundle procedure. */
export function skillMarkdown(): string {
  const frontmatter = ["---", `name: ${SKILL_NAME}`, `description: ${JSON.stringify(DESCRIPTION)}`];
  return [...frontmatter, "---", "", PROCEDURE, ""].join("\n");
}

/** Builds the Skills section for the target's agent instruction file. */
export function instructionBody(): string {
  return [
    "## Skills",
    "",
    `Generated: \`${SKILL_PATH}\`, the skill \`${SKILL_NAME}\`.`,
    "",
    `- when it triggers: ${DESCRIPTION}`,
    "- what it produces: `.work/handoff/<slug>/handoff.md`, copies of the cited evidence, and",
    "  `.work/handoff/<slug>.tar.gz`. It writes files only; nothing is sent or published, and a",
    "  human judges and sends.",
    "- what it is: a procedure, not a capability. The skill tells you what to gather and how to",
    "  rate readiness; your tools do the work, and it grants none.",
    "",
    "### What the live check proves",
    "",
    "The studio wraps an exact copy of the skill in a throwaway plugin and runs two cases",
    "with `claude plugin eval`: one request the skill should trigger on and one unrelated",
    "request it should not. It proves that the Skill tool fired on the first and not on the",
    "second in that run. It does not prove the procedure is followed or that a bundle is good.",
  ].join("\n");
}
