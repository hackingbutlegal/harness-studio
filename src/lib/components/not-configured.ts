/** The one "not built" line every component uses when its settings are missing. */
export function notConfigured(name: string): string {
  return `components["${name}"] in the target config (not set; add it on the Generate tab)`;
}
