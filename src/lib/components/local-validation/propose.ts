import type { ProposeSpec } from "@/lib/components/types";
import { COMMAND_PATTERN } from "@/lib/settings-proposal/schema";

/** What a Claude run needs to propose readiness probes from the repo. */
export const propose: ProposeSpec = {
  expert:
    "An engineer reads the compose file and the Dockerfile for the port the app listens on " +
    "and any healthcheck, then finds the route that answers health, status or ready and the " +
    "handler that rejects a bad login, because the normal-operation probe needs a request " +
    "that only succeeds when the app and what it depends on both work. Every URL points at " +
    "the local instance, and the identity field and value are copied from the handler's " +
    "response shape, not guessed. The tool probe names the one command the agent cannot " +
    "research without. A repo with nothing to run gets command probes against the package " +
    "manager and the test script instead of a URL.",
  readingPlan: [
    "compose.yaml or docker-compose.yml for ports and healthcheck",
    "Dockerfile for EXPOSE",
    "routes matching health or status or ready",
    "the login or auth handler",
    ".env.example",
  ],
  fieldGuide: [
    "settings: a list of 1 to 4 probes holding one of each kind: reach, tool and " +
      "normal-operation.",
    "kind: reach (the app answers), tool (a needed program runs) or normal-operation (a real " +
      "request travels the dependency chain).",
    "run: either {command} or {url, identityField, identityEquals} with optional method, " +
      "body, expectStatus and insecureTls; never both shapes in one probe.",
    "command: plain argv run without a shell, at most 80 characters; no pipes, &&, " +
      "redirects, $VAR or NAME=value prefixes.",
    "url: a loopback address such as http://127.0.0.1:<port>/path, at most 80 characters, " +
      "with the port the compose file or Dockerfile shows.",
    "method, body, expectStatus: GET when omitted; POST only with a body (form data, at most " +
      "80 characters, credentials that cannot be valid); expectStatus is the exact status " +
      "required, any 2xx when omitted, usually 401 for a bad login.",
    "insecureTls: true only for local HTTPS with an untrusted certificate.",
    "identityField and identityEquals: a field in the JSON response and the value that proves " +
      "the answer is this app's own (at most 30 and 40 characters); read both from the handler.",
  ],
  capsSentence:
    "at most 4 probes; command, url and body at most 80 characters each; identityField at " +
    "most 30 and identityEquals at most 40.",
  caps: {
    "/": { maxItems: 4 },
    "/*/run/command": { maxLength: 80, pattern: COMMAND_PATTERN },
    "/*/run/url": { maxLength: 80 },
    "/*/run/body": { maxLength: 80 },
    "/*/run/identityField": { maxLength: 30 },
    "/*/run/identityEquals": { maxLength: 40 },
  },
  codeGraphConcepts: ["health check endpoint", "login authentication handler"],
  crossChecks: ["loopback-host", "script-exists"],
};
