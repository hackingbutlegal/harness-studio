import { z } from "zod";

import { tokenizeCommand } from "@/lib/adapters/probes";

const filterName = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,39}$/, "name must be lowercase letters, digits or -");

/**
 * A jq program passed as one argv word. The studio runs `jq <program> <file>`, so a program
 * starting with `-` would be read as an option; the generated script's `jq -f` would not.
 */
const jqProgram = z
  .string()
  .min(1)
  .refine((program) => !program.trimStart().startsWith("-"), {
    message: "a jq program must not start with - (jq reads it as an option); wrap it in ( )",
  });

/**
 * The noisy command, run as argv without a shell, so it must tokenize. The check runs it as
 * `env <guard> <argv>`, and env would read a first word like `NAME=value` as a variable, so
 * the first word must be the program.
 */
const command = z
  .string()
  .min(1)
  .superRefine((value, ctx) => {
    let program: string | undefined;
    try {
      [program] = tokenizeCommand(value);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      ctx.addIssue({
        code: "custom",
        message: `command cannot be split into argv (${message}); use plain words and quotes`,
      });
    }
    if (program?.includes("=")) {
      ctx.addIssue({
        code: "custom",
        message:
          `command's first word "${program}" contains "="; the first word must be the ` +
          "program to run (variables cannot be set this way without a shell)",
      });
    }
  });

const filterSchema = z.discriminatedUnion("kind", [
  /** Keeps what the jq program emits, as JSON. */
  z.object({ kind: z.literal("jq"), expr: jqProgram }),
  /** Keeps lines matching this extended regex; `grep -f` reads one pattern per line. */
  z.object({
    kind: z.literal("grep"),
    pattern: z
      .string()
      .min(1)
      .refine((pattern) => !/[\r\n]/.test(pattern), {
        message: "pattern must be one line: grep -f reads each line as a separate pattern",
      }),
  }),
]);

const predicateSchema = z.discriminatedUnion("kind", [
  /** The filtered output must contain this text. */
  z.object({ kind: z.literal("contains"), text: z.string().min(1) }),
  /** `jq -e <test>` over the filtered output must succeed. */
  z.object({ kind: z.literal("jq"), test: jqProgram }),
]);

const contextFilterSchema = z.object({
  name: filterName,
  /** The question the filtered output must answer. */
  question: z.string().min(1),
  command,
  filter: filterSchema,
  /** Defines "contains the answer", so the check is deterministic. */
  predicate: predicateSchema,
});

/** App-owned settings for Context Management, stored under `components` in the config. */
export const contextManagementConfigSchema = z.object({
  filters: z
    .array(contextFilterSchema)
    .min(1)
    .superRefine((filters, ctx) => {
      const seen = new Set<string>();
      for (const [index, { name }] of filters.entries()) {
        if (seen.has(name)) {
          ctx.addIssue({
            code: "custom",
            message: `duplicate filter name "${name}": each filter needs its own files`,
            path: [index, "name"],
          });
        }
        seen.add(name);
      }
    }),
});

export type ContextManagementConfig = z.infer<typeof contextManagementConfigSchema>;
export type ContextFilter = z.infer<typeof contextFilterSchema>;
