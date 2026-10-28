/** The component panel's tabs and the keyboard rule that moves between them. */

export const TABS = ["Learn", "Generate", "Evaluate", "Evidence"] as const;
export type Tab = (typeof TABS)[number];

const STEP: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1 };

/**
 * The tab an arrow, Home or End key moves to from `current`, following the ARIA tabs
 * pattern (arrows wrap around), or null for any other key.
 */
export function tabAfterKey(current: Tab, key: string): Tab | null {
  const last = TABS.length - 1;
  if (key === "Home") return TABS[0];
  if (key === "End") return TABS[last] ?? null;
  const step = STEP[key];
  if (step === undefined) return null;
  const index = (TABS.indexOf(current) + step + TABS.length) % TABS.length;
  return TABS[index] ?? null;
}
