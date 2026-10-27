import { z } from "zod";

import { tokenizeCommand } from "@/lib/adapters/probes";

/**
 * Names a command may not take because another generated script or recipe uses them: the
 * status view, Local Validation's lab-up, readiness and stop, and External Integrations'
 * `scripts/gh-fact.sh`.
 */
const RESERVED_RECIPE_NAMES: readonly string[] = [
  "status",
  "lab-up",
  "readiness",
  "stop",
  "gh-fact",
];

/**
 * Prefixes a command name may not start with: Context Management generates
 * `scripts/filter-<name>.sh` and Deterministic Tools `scripts/scan-<id>.sh`.
 */
const RESERVED_RECIPE_PREFIXES: readonly string[] = ["filter-", "scan-"];

const MARKER_PREFIXES = ["<!-- harness-studio:", "<!-- /harness-studio:"];
const NO_MARKER = { message: "must not contain a harness-studio marker" };

function noMarker(value: string): boolean {
  return !MARKER_PREFIXES.some((prefix) => value.includes(prefix));
}

/** A justfile recipe name must start with a letter, so a command name does too. */
const recipeName = z
  .string()
  .regex(
    /^[a-z][a-z0-9-]{0,39}$/,
    "name must start with a lowercase letter, then lowercase letters, digits or -",
  )
  .refine((name) => !RESERVED_RECIPE_NAMES.includes(name), {
    message: `name is reserved for another generated recipe (${RESERVED_RECIPE_NAMES.join(", ")})`,
  })
  .refine((name) => !RESERVED_RECIPE_PREFIXES.some((prefix) => name.startsWith(prefix)), {
    message:
      "name must not start with filter- or scan-: Context Management generates " +
      "scripts/filter-<name>.sh and Deterministic Tools scripts/scan-<id>.sh",
  });

/** Checked with the same tokenizer `plan` uses, so a bad command fails at confirm time. */
const commandText = z
  .string()
  .min(1)
  .refine(noMarker, NO_MARKER)
  .superRefine((command, ctx) => {
    try {
      tokenizeCommand(command);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      ctx.addIssue({
        code: "custom",
        message: `${message}; commands are plain argv: quotes group words, no pipes or $VAR`,
      });
    }
  });

const commandSchema = z.object({
  name: recipeName,
  /** Run without a shell: whitespace splits arguments, quotes group them. */
  command: commandText,
  description: z.string().min(1).refine(noMarker, NO_MARKER),
  /** Read-only and harmless, so the live check may run it; false when omitted. */
  safe: z.boolean().optional(),
});

/** App-owned settings for Operational Interfaces, stored under `components` in the config. */
export const operationalInterfacesConfigSchema = z.object({
  /** The commands the user keeps retyping, each generated as a named recipe. */
  commands: z
    .array(commandSchema)
    .min(1)
    .superRefine((commands, ctx) => {
      const seen = new Set<string>();
      for (const [index, { name }] of commands.entries()) {
        if (seen.has(name)) {
          ctx.addIssue({
            code: "custom",
            message: `duplicate command name "${name}"; each recipe needs its own name`,
            path: [index, "name"],
          });
        }
        seen.add(name);
      }
    }),
});

export type OperationalInterfacesConfig = z.infer<typeof operationalInterfacesConfigSchema>;
export type OperationalCommand = OperationalInterfacesConfig["commands"][number];
