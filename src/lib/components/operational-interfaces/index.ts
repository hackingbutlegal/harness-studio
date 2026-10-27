import { BadRequestError } from "@/lib/api/errors";
import type { Component } from "@/lib/components/types";
import { targetRevision } from "@/lib/evidence/git";

const NAME = "operational-interfaces";
const PENDING = "Operational Interfaces is not implemented yet";

/** Placeholder until the Operational Interfaces component lands; it never reports a pass. */
export const operationalInterfaces: Component = {
  name: NAME,
  title: "Operational Interfaces",
  dependsOn: ["local-validation"],
  evidenceFile: `.work/evidence/${NAME}.md`,
  describe: () => PENDING,
  missing: async () => [PENDING],
  plan: async () => {
    throw new BadRequestError(PENDING);
  },
  evaluate: async (ctx) => ({
    component: NAME,
    state: "not-established",
    observed: [],
    interpreted: [PENDING],
    openQuestions: [],
    limit: "nothing was checked",
    evidencePaths: [],
    gap: PENDING,
    ranAt: ctx.now().toISOString(),
    targetRevision: await targetRevision(ctx.cfg.repoPath, ctx.run),
  }),
};
