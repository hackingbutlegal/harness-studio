import type { Decision } from "@/lib/components/types";
import type { ReadinessProbe, TargetConfig } from "@/lib/config/target-config";
import { allDefault } from "@/lib/components/proposal";
import type { Proposal } from "@/lib/components/types";

/** The decisions behind a readiness check, in the order to make them. */
export function decisions(): readonly Decision[] {
  return [
    {
      question: "How does the studio run this repo?",
      why:
        "Start, stop and readiness are declared per target. A compose file is a managed " +
        "runtime; anything you run yourself, or a repo with nothing to run, is no managed runtime.",
      options: ["compose", "no-runtime"],
      default: "set at onboarding",
    },
    {
      question: "What proves the app answers (reach)?",
      why:
        "A URL or command that fails when the process is down. Alone it is the trap: an app can " +
        "answer HTTP 200 while its database is down.",
    },
    {
      question: "Which tool must work (tool)?",
      why: "The one command the agent cannot research without, for example the container CLI.",
    },
    {
      question: "What harmless normal operation travels the dependency chain?",
      why:
        "The probe that catches 'started is not working': a request that only succeeds when the " +
        "app and what it depends on both work, such as a login with known-bad credentials " +
        "returning the app's own structured error.",
    },
  ];
}

/** Example probes for the target: URL probes against a local app and the engine as the tool. */
export function exampleSettings(cfg: Pick<TargetConfig, "containerEngine">): ReadinessProbe[] {
  const engine = cfg.containerEngine;
  return [
    {
      kind: "reach",
      run: { url: "http://127.0.0.1:8080/status", identityField: "service", identityEquals: "app" },
    },
    { kind: "tool", run: { command: `${engine} compose version` } },
    {
      kind: "normal-operation",
      run: {
        url: "http://127.0.0.1:8080/api/session",
        method: "POST",
        body: "username=harness-studio-probe&password=known-bad",
        expectStatus: 401,
        identityField: "error",
        identityEquals: "bad_credentials",
      },
    },
  ];
}

/** Proposes the example probes, all from defaults. */
export function proposeSettings(cfg: Pick<TargetConfig, "containerEngine">): Proposal {
  return allDefault(exampleSettings(cfg));
}
