import type { ProposeSpec } from "@/lib/components/types";

/** What a Claude run needs to propose the bounded GitHub fact from the repo. */
export const propose: ProposeSpec = {
  expert:
    "An engineer looks for the question the checkout cannot answer: the README badges and " +
    "the workflows under .github/ say which GitHub signals the team watches, and the " +
    "repository field in package.json or the origin remote names the repo. The slug is " +
    "pinned only when the remote is not the repo the question is about. Required fields " +
    "come from the GitHub repository API response, such as default_branch, pushed_at or " +
    "open_issues_count; a field the API does not return blocks every record, so a name not " +
    "seen in that response is an open question, not a setting.",
  readingPlan: ["README.md for badges", ".github/workflows/*.yml", "package.json repository field"],
  fieldGuide: [
    "question: the one thing the local checkout cannot answer, at most 120 characters; the " +
      "record starts with it.",
    "slug: owner/repo on GitHub, at most 60 characters; omit it to derive it from the origin " +
      "remote, set it only when the remote is not the repo the question is about.",
    "requiredFields: at most 6 response field names or dotted paths such as owner.login, " +
      "each at most 30 characters, besides full_name; a missing field blocks the record. Omit " +
      "to require default_branch and pushed_at.",
    "staleAfterHours: a positive number of hours after which a saved record is stale; 24 " +
      "when omitted.",
    'auth: omit it for a public repo; set "gh" only when the repo is private, so the fetch ' +
      "runs through the gh CLI's login on this machine.",
  ],
  capsSentence:
    "question at most 120 characters; slug at most 60; at most 6 requiredFields of 30 " +
    "characters each.",
  caps: {
    "/question": { maxLength: 120 },
    "/slug": { maxLength: 60 },
    "/requiredFields": { maxItems: 6 },
    "/requiredFields/*": { maxLength: 30 },
  },
  codeGraphConcepts: [],
  crossChecks: ["github-field-known"],
};
