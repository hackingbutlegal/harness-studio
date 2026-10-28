import type { ProposeSpec } from "@/lib/components/types";

/** What a Claude run needs to propose rules of engagement from the repo. */
export const propose: ProposeSpec = {
  expert:
    "An engineer reads .env.example and the deploy configuration (vercel.json, fly.toml, " +
    "Terraform, k8s manifests, compose) for the hosts the code talks to, then greps src for " +
    "https:// to see which external services a request could reach; in scope stays the local " +
    "instance plus what the task needs, and everything else is named out of scope in words. " +
    "Stop conditions name what this repo could expose: a credential in a file or response, a " +
    "request leaving the allowlist, a write to a production resource. A custom rule earns a " +
    "deny pattern only when the forbidden command has a fixed spelling and the example " +
    "command is one the pattern matches; all library rules stay selected unless the repo " +
    "makes one meaningless.",
  readingPlan: [
    ".env.example",
    "vercel.json or fly.toml or *.tf or k8s/ for deploy targets",
    "compose.yaml or docker-compose.yml",
    "grep https:// in src",
    "README.md for environments",
  ],
  fieldGuide: [
    "library: the rule ids to include from no-ai-attribution-commit, egress-allowlist, " +
      "no-settings-write, in-scope-paths-only, no-real-credentials, no-identity-disclosure " +
      "and stop-and-report; at least one, usually all seven.",
    "custom: at most 2 rules {id, text, denyPattern?, denyExample?}; id a lowercase slug at " +
      "most 24 characters, text at most 80. denyPattern is a JavaScript regular expression at " +
      "most 60 characters matched case insensitively against the Bash command and needs " +
      "denyExample, a command at most 60 characters it matches; without a pattern the rule " +
      "is advisory.",
    "scope.inScopeHosts: at most 6 hostnames or IPs (optional *. prefix or :port), at most 40 " +
      "characters each; loopback and api.github.com are expected, anything else needs a reason.",
    "scope.inScopePaths: 1 to 4 paths relative to the repo the agent may write under, at " +
      "most 40 characters each; . means the whole repo.",
    "scope.outOfScope: at most 4 items of 70 characters naming systems, data or actions out " +
      "of scope, in words.",
    "scope.stopConditions: 1 to 4 conditions of 90 characters under which the agent stops " +
      "and reports instead of continuing.",
  ],
  capsSentence:
    "at most 7 library ids; at most 2 custom rules with id at most 24 characters, text at " +
    "most 80, denyPattern and denyExample at most 60; at most 6 hosts of 40; at most 4 paths " +
    "of 40; at most 4 outOfScope items of 70; at most 4 stopConditions of 90.",
  caps: {
    "/library": { maxItems: 7 },
    "/custom": { maxItems: 2 },
    "/custom/*/id": { maxLength: 24 },
    "/custom/*/text": { maxLength: 80 },
    "/custom/*/denyPattern": { maxLength: 60 },
    "/custom/*/denyExample": { maxLength: 60 },
    "/scope/inScopeHosts": { maxItems: 6 },
    "/scope/inScopeHosts/*": { maxLength: 40 },
    "/scope/inScopePaths": { maxItems: 4 },
    "/scope/inScopePaths/*": { maxLength: 40 },
    "/scope/outOfScope": { maxItems: 4 },
    "/scope/outOfScope/*": { maxLength: 70 },
    "/scope/stopConditions": { maxItems: 4 },
    "/scope/stopConditions/*": { maxLength: 90 },
  },
  codeGraphConcepts: [
    "outbound HTTP request to external service",
    "destructive database operation",
  ],
  crossChecks: ["loopback-host"],
};
