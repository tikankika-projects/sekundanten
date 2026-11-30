import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadLibrary } from "../dist/library.js";

export async function verifyMethodLibrary(root = process.cwd()) {
  const library = await loadLibrary(resolve(root));
  return {
    ok: true, fileCount: library.inventory.fileCount,
    originCounts: library.inventory.originCounts,
    files: library.inventory.files.map(entry => ({
      path: entry.path, origin: entry.origin, sha256: entry.sha256, bytes: entry.bytes,
      version: entry.frontmatter.version, status: entry.frontmatter.status, independentRegularFile: true,
    })),
    knownUnwrittenParts: library.inventory.knownUnwrittenParts,
    activation: library.inventory.activation, inventorySha256: library.identity,
  };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(JSON.stringify(await verifyMethodLibrary(), null, 2)); }
  catch { console.error("The library inventory or its resources failed verification."); process.exitCode = 1; }
}
