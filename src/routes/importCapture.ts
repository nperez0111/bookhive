import { lstat, mkdir, rename, statfs } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStorage } from "unstorage";
import fsLite from "unstorage/drivers/fs-lite";
import type { ImportType } from "../workers/import/types";

const base = join(tmpdir(), "bookhive-imports");
const storage = createStorage({ driver: fsLite({ base }) });

/** Best effort. Never send file data, paths or filesystem errors to telemetry. */
export async function captureImport(
  did: string,
  type: ImportType,
  csvData: ArrayBuffer,
  preferGoodreads: boolean,
) {
  try {
    await mkdir(base, { recursive: true, mode: 0o700 });
    const dir = await lstat(base);
    if (!dir.isDirectory() || dir.uid !== process.getuid?.() || (dir.mode & 0o077) !== 0)
      return "unsafe_directory";
    const disk = await statfs(base);
    if (disk.bavail * disk.bsize - csvData.byteLength < 1024 ** 3) return "low_space";

    // Unstorage maps colons to path separators. Keep the DID in one component
    // and never use a client-supplied filename. Workers share this directory.
    const key = `${encodeURIComponent(did)}:${Date.now()}-${type}${preferGoodreads ? "-replace" : ""}-${crypto.randomUUID()}.csv`;
    const path = join(base, ...key.split(":"));
    try {
      await storage.setItemRaw(`${key}.part`, Buffer.from(csvData));
      await rename(`${path}.part`, path);
    } catch {
      await storage.removeItem(`${key}.part`);
      return "failed";
    }
    return "saved";
  } catch {
    return "failed";
  }
}
