import { z } from "zod";

const recipeName = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,39}$/, "name must be lowercase letters, digits or -");

/** App-owned settings for Operational Interfaces, stored under `components` in the config. */
export const operationalInterfacesConfigSchema = z.object({
  /** The commands the user keeps retyping, each generated as a named recipe. */
  commands: z
    .array(
      z.object({
        name: recipeName,
        /** Run without a shell: whitespace splits arguments, quotes group them. */
        command: z.string().min(1),
        description: z.string().min(1),
        /** Read-only and harmless, so the live check may run it; false when omitted. */
        safe: z.boolean().optional(),
      }),
    )
    .min(1),
});

export type OperationalInterfacesConfig = z.infer<typeof operationalInterfacesConfigSchema>;
