import { execFile, type ExecFileException } from "node:child_process";

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  cwd?: string;
  timeoutMs?: number;
}

/** The single process boundary: runs a command without a shell and never throws. */
export type Runner = (cmd: string, args: string[], opts?: RunOptions) => Promise<RunResult>;

/**
 * `env` assignments that force `core.fsmonitor` off for any git a child process runs in the
 * target repo, the same guard the studio's own git calls use. Prefix an argv with
 * `["env", ...GIT_GUARD_ENV]`, so no shell is involved.
 */
export const GIT_GUARD_ENV = [
  "GIT_CONFIG_COUNT=1",
  "GIT_CONFIG_KEY_0=core.fsmonitor",
  "GIT_CONFIG_VALUE_0=false",
];

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_BUFFER_BYTES = 16 * 1024 * 1024;
const SHA_PATTERN = /^[0-9a-f]{40}$/;

/** The exit code a run resolves with when the runner killed it at `timeoutMs`. */
export const TIMEOUT_CODE = 124;
type Env = Record<string, string | undefined>;
const APP_ENV_NAMES = new Set(["NODE_ENV", "PORT", "INIT_CWD"]);
const APP_ENV_PREFIXES = ["NEXT_", "__NEXT_", "npm_", "PNPM_"];

/**
 * The environment a target command runs with: this process's, minus what Next.js and pnpm
 * set for the app itself. `NODE_ENV=production` from `next start` would otherwise reach the
 * target's own test runner and change what it does.
 */
export function targetEnv(source: Env = process.env): NodeJS.ProcessEnv {
  const env: Env = {};
  for (const [name, value] of Object.entries(source)) {
    if (APP_ENV_NAMES.has(name)) continue;
    if (APP_ENV_PREFIXES.some((prefix) => name.startsWith(prefix))) continue;
    env[name] = value;
  }
  // Next.js declares NODE_ENV as required on ProcessEnv; leaving it out is the point here.
  return env as NodeJS.ProcessEnv;
}
const MAXBUFFER_ERROR = "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";

function withNote(stderr: string, note: string): string {
  const separator = stderr === "" || stderr.endsWith("\n") ? "" : "\n";
  return `${stderr}${separator}[runner] ${note}\n`;
}

function settle(
  error: ExecFileException | null,
  output: { stdout: string; stderr: string },
  timeoutNote: string | null,
): RunResult {
  const { stdout, stderr } = output;
  if (timeoutNote !== null) {
    return { code: TIMEOUT_CODE, stdout, stderr: withNote(stderr, timeoutNote) };
  }
  if (error === null) {
    return { code: 0, stdout, stderr };
  }
  if (error.code === MAXBUFFER_ERROR) {
    return { code: 1, stdout, stderr: withNote(stderr, "output exceeded the buffer limit") };
  }
  const code = typeof error.code === "number" ? error.code : 1;
  return { code, stdout, stderr: stderr === "" ? error.message : stderr };
}

/**
 * Runs `cmd` with `args` via execFile (no shell) in the environment `targetEnv` gives.
 *
 * Resolves with the exit code instead of throwing. A timeout hard-kills the child
 * and always resolves with code 124, whatever the child's own exit status. A spawn
 * failure resolves with a non-zero code and the error message in `stderr`.
 */
export const defaultRunner: Runner = (cmd, args, opts = {}) =>
  new Promise((resolve) => {
    const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    let timeoutNote: string | null = null;
    const child = execFile(
      cmd,
      args,
      { cwd: opts.cwd, env: targetEnv(), maxBuffer: MAX_BUFFER_BYTES, encoding: "utf8" },
      (error, stdout, stderr) => {
        clearTimeout(timer);
        resolve(settle(error, { stdout, stderr }, timeoutNote));
      },
    );
    const timer = setTimeout(() => {
      timeoutNote = `timed out after ${timeoutMs}ms`;
      child.kill("SIGKILL");
    }, timeoutMs);
  });

/**
 * Returns the target repo's HEAD SHA, or "unknown" if it cannot be determined.
 *
 * fsmonitor is disabled so a repo-configured monitor program never runs.
 */
export async function targetRevision(
  repoPath: string,
  run: Runner = defaultRunner,
): Promise<string> {
  try {
    const args = ["-C", repoPath, "-c", "core.fsmonitor=false", "rev-parse", "HEAD"];
    const { code, stdout } = await run("git", args);
    const sha = stdout.trim();
    return code === 0 && SHA_PATTERN.test(sha) ? sha : "unknown";
  } catch {
    return "unknown";
  }
}
