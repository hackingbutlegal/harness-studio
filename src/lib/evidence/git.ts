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

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_BUFFER_BYTES = 16 * 1024 * 1024;
const SHA_PATTERN = /^[0-9a-f]{40}$/;

function exitCode(error: ExecFileException): number {
  return typeof error.code === "number" ? error.code : 1;
}

/**
 * Runs `cmd` with `args` via execFile (no shell).
 *
 * Resolves with the exit code instead of throwing. A spawn failure or timeout
 * resolves with a non-zero code and the error message in `stderr`.
 */
export const defaultRunner: Runner = (cmd, args, opts = {}) =>
  new Promise((resolve) => {
    execFile(
      cmd,
      args,
      {
        cwd: opts.cwd,
        timeout: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        maxBuffer: MAX_BUFFER_BYTES,
        encoding: "utf8",
      },
      (error, stdout, stderr) => {
        if (error === null) {
          resolve({ code: 0, stdout, stderr });
          return;
        }
        const detail = stderr === "" ? error.message : stderr;
        resolve({ code: exitCode(error), stdout, stderr: detail });
      },
    );
  });

/** Returns the target repo's HEAD SHA, or "unknown" if it cannot be determined. */
export async function targetRevision(
  repoPath: string,
  run: Runner = defaultRunner,
): Promise<string> {
  try {
    const { code, stdout } = await run("git", ["-C", repoPath, "rev-parse", "HEAD"]);
    const sha = stdout.trim();
    return code === 0 && SHA_PATTERN.test(sha) ? sha : "unknown";
  } catch {
    return "unknown";
  }
}
