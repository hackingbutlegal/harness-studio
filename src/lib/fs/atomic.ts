import { randomUUID } from "node:crypto";
import { chmod, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export interface AtomicWriteOptions {
  /** Permission bits for the written file; the process umask applies when omitted. */
  mode?: number;
}

/**
 * Writes a file atomically: a fresh temp file next to it, then a rename over it.
 *
 * The temp name is `<path>.<pid>.<uuid>.tmp` and is opened exclusively, so a planted
 * `<path>.tmp` (or any other pre-existing name) is never written through. The rename
 * replaces a symlink at `path` rather than following it; callers that must refuse a
 * symlinked `path` check that themselves.
 *
 * Args:
 *   path: Absolute destination path. Missing parent directories are created.
 *   content: UTF-8 text to write.
 *   options: Optional `mode` for the written file.
 *
 * Throws:
 *   The underlying filesystem error, after removing the temp file.
 */
export async function writeFileAtomic(
  path: string,
  content: string,
  options: AtomicWriteOptions = {},
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmpPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmpPath, content, { encoding: "utf8", flag: "wx" });
    if (options.mode !== undefined) await chmod(tmpPath, options.mode);
    await rename(tmpPath, path);
  } catch (error) {
    await rm(tmpPath, { force: true });
    throw error;
  }
}
