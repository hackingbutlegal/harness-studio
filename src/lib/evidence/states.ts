/** Component outcome states. A module of its own so browser code can import it. */
export const COMPONENT_STATES = [
  "established",
  "blocked",
  "failed",
  "not-established",
  "not-needed",
] as const;

export type ComponentState = (typeof COMPONENT_STATES)[number];
