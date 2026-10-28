import { z } from "zod";

import { isScanRoot } from "@/lib/components/deterministic-tools/config";

/** Repo-relative directory holding the threads when `threadsDir` is omitted. */
export const DEFAULT_THREADS_DIR = "threads";

/**
 * App-owned settings for Memory, stored under `components` in the config. The generated
 * templates are the book's thread index and evidence record; the seed thread gives the first
 * thread its question so the files are not empty placeholders.
 */
export const memoryConfigSchema = z
  .object({
    /** Repo-relative directory for `index.md` and `thr-NNN/`; `threads` when omitted. */
    threadsDir: z
      .string()
      .refine(isScanRoot, "threadsDir must be a clean repo-relative path such as threads")
      .optional(),
    /** The first thread's question; the target's task when omitted. */
    seed: z
      .object({
        question: z.string().min(1),
        assessment: z.string().min(1).optional(),
        nextAction: z.string().min(1).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export type MemoryConfig = z.infer<typeof memoryConfigSchema>;

/** A complete example entry, shown when the config is missing. */
export const EXAMPLE_CONFIG: MemoryConfig = {
  threadsDir: DEFAULT_THREADS_DIR,
  seed: {
    question: "Can a user with the viewer role delete a report they should not control?",
    assessment: "Not tested yet. No deletion path has been exercised against the target.",
    nextAction: "Attempt one deletion request as a viewer in the isolated target and record it.",
  },
};
