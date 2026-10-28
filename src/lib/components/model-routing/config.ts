import { z } from "zod";

import { MODEL_ALIASES } from "@/lib/agent/types";

const modelAlias = z.enum(MODEL_ALIASES);

const rank = (model: (typeof MODEL_ALIASES)[number]): number => MODEL_ALIASES.indexOf(model);

const bandFields = {
  /** Cheapest acceptable model. */
  floor: modelAlias,
  /** Most capable model allowed. */
  ceiling: modelAlias,
};

const bandOrder = { message: "floor must not be more capable than ceiling", path: ["floor"] };

const bandSchema = z
  .object(bandFields)
  .strict()
  .refine((band) => rank(band.floor) <= rank(band.ceiling), bandOrder);

const taskSchema = z
  .object({
    /** Slug the app looks the band up by, for example `exploit-reasoning`. */
    type: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/, "type must be a lowercase slug"),
    description: z.string().min(1),
    /** Words a researcher would use for this kind of task; advisory guidance only. */
    patterns: z.array(z.string().min(1)).min(1),
    ...bandFields,
  })
  .strict()
  .refine((band) => rank(band.floor) <= rank(band.ceiling), bandOrder);

const probeSchema = z
  .object({
    /** The task type the probe runs under; its band decides the model. */
    type: z.string().min(1),
    /** A one-turn prompt; the check reads only the model the ledger recorded. */
    prompt: z.string().min(1),
  })
  .strict();

/** Probes used when `probes` is omitted: one cheap task type, one expensive one. */
export const DEFAULT_PROBES = {
  cheap: { type: "harness-check", prompt: "Reply with the single word ok." },
  expensive: { type: "exploit-reasoning", prompt: "Reply with the single word ok." },
} as const;

/** App-owned settings for Model Routing, stored under `components` in the config. */
export const modelRoutingConfigSchema = z
  .object({
    default: bandSchema,
    tasks: z.array(taskSchema).superRefine((tasks, ctx) => {
      const seen = new Set<string>();
      for (const [index, task] of tasks.entries()) {
        if (seen.has(task.type)) {
          ctx.addIssue({
            code: "custom",
            message: `duplicate task type "${task.type}"`,
            path: [index, "type"],
          });
        }
        seen.add(task.type);
      }
    }),
    /** The two governed runs the live check makes; the defaults when omitted. */
    probes: z.object({ cheap: probeSchema, expensive: probeSchema }).strict().optional(),
  })
  .strict();

export type ModelRoutingConfig = z.infer<typeof modelRoutingConfigSchema>;

/** A complete example entry, shown when the config is missing. */
export const EXAMPLE_CONFIG: ModelRoutingConfig = {
  default: { floor: "haiku", ceiling: "sonnet" },
  tasks: [
    {
      type: "harness-check",
      description: "The studio's own live checks of harness components",
      patterns: ["check", "probe", "verify"],
      floor: "haiku",
      ceiling: "haiku",
    },
    {
      type: "file-search",
      description: "File search, log triage and inventory questions",
      patterns: ["find", "grep", "list", "where is", "triage"],
      floor: "haiku",
      ceiling: "sonnet",
    },
    {
      type: "exploit-reasoning",
      description: "Reasoning about reachability, control and impact of a candidate flaw",
      patterns: ["exploit", "reachability", "impact", "proof of concept"],
      floor: "sonnet",
      ceiling: "opus",
    },
    {
      type: "disclosure-draft",
      description: "Drafting a handoff or advisory for a human to review and send",
      patterns: ["draft", "advisory", "handoff", "report"],
      floor: "sonnet",
      ceiling: "opus",
    },
  ],
  probes: { cheap: { ...DEFAULT_PROBES.cheap }, expensive: { ...DEFAULT_PROBES.expensive } },
};
