import { z } from "zod";

const filterName = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,39}$/, "name must be lowercase letters, digits or -");

const filterSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("jq"), expr: z.string().min(1) }),
  z.object({ kind: z.literal("grep"), pattern: z.string().min(1) }),
]);

const predicateSchema = z.discriminatedUnion("kind", [
  /** The filtered output must contain this text. */
  z.object({ kind: z.literal("contains"), text: z.string().min(1) }),
  /** `jq -e <test>` over the filtered output must succeed. */
  z.object({ kind: z.literal("jq"), test: z.string().min(1) }),
]);

/** App-owned settings for Context Management, stored under `components` in the config. */
export const contextManagementConfigSchema = z.object({
  filters: z
    .array(
      z.object({
        name: filterName,
        /** The question the filtered output must answer. */
        question: z.string().min(1),
        /** The noisy command, run without a shell. */
        command: z.string().min(1),
        filter: filterSchema,
        /** Defines "contains the answer", so the check is deterministic. */
        predicate: predicateSchema,
      }),
    )
    .min(1),
});

export type ContextManagementConfig = z.infer<typeof contextManagementConfigSchema>;
