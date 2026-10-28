import type { OperationalInterfacesConfig } from "@/lib/components/operational-interfaces/config";
import type { Decision } from "@/lib/components/types";
import type { TargetConfig } from "@/lib/config/target-config";
import { allDefault } from "@/lib/components/proposal";
import type { Proposal } from "@/lib/components/types";

/** The decisions behind named recipes, in the order to make them. */
export function decisions(): readonly Decision[] {
  return [
    {
      question: "Which commands do you keep retyping?",
      why:
        "Each becomes a named recipe the agent and you run the same way. A command that is " +
        "typed once does not earn a recipe.",
    },
    {
      question: "Which of them are safe to run during a live check?",
      why:
        "Only a read-only, harmless command may be marked safe; the check runs those and " +
        "compares their output with the recorded recipe. Anything that writes stays unsafe.",
      default: "none are safe",
    },
    {
      question: "What should the status view show?",
      why:
        "The view reads the same .work/ files the studio reads, so the UI and the files never " +
        "disagree. It is generated; you decide only whether to keep an existing justfile.",
    },
  ];
}

/**
 * Example recipes: a build and a test run marked safe. With the `compose` adapter it adds a
 * log tail; without a managed runtime there are no containers to read, so it does not.
 * Local Validation's `status`, `readiness` and `stop` recipes are always generated.
 */
function defaultSettings(cfg: TargetConfig): OperationalInterfacesConfig {
  const test = {
    name: "test",
    command: "pnpm test",
    description: "Run the test suite",
    safe: true,
  };
  const build = { name: "build", command: "pnpm build", description: "Build the app" };
  if (cfg.orchestration.adapter !== "compose") {
    return { commands: [test, build] };
  }
  return {
    commands: [
      test,
      {
        name: "logs",
        command: `${cfg.containerEngine} compose logs --tail 100`,
        description: "Last 100 lines from every container",
        safe: true,
      },
      build,
    ],
  };
}

/** Proposes the example settings, all from defaults. */
export function proposeSettings(cfg: TargetConfig): Proposal {
  return allDefault(defaultSettings(cfg));
}
