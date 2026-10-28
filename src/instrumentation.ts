/** Prints the per-launch session token once when the Node.js server starts. */
export async function register(): Promise<void> {
  if (process.env["NEXT_RUNTIME"] !== "nodejs") return;
  const { getSessionToken } = await import("@/lib/safety/auth");
  const token = getSessionToken();
  const port = process.env["PORT"] ?? "3000";
  console.log(`harness-studio token: ${token}`);
  console.log(`harness-studio UI: http://127.0.0.1:${port}/#token=${token}`);
}
