/** Prints the per-launch session token once when the Node.js server starts. */
export async function register(): Promise<void> {
  if (process.env["NEXT_RUNTIME"] !== "nodejs") return;
  const { getSessionToken } = await import("@/lib/safety/auth");
  console.log(`harness-studio token: ${getSessionToken()}`);
}
