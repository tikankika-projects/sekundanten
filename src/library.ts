import { osMetadata } from './os-metadata.js';
import { samePath, supportedIdentity } from './platform.js';
import { lstat, realpath, opendir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";
import { readBounded, sha256 } from "./catalogue.js";
import { fail } from "./errors.js";

const pathSchema = z.string().max(256).regex(/^methodology\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.md$/);
const hashSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const inventorySchema = z.strictObject({
  schemaVersion: z.literal(1),
  status: z.string().max(2048),
  fileCount: z.number().int().min(1).max(256),
  activation: z.string().max(2048),
  knownUnwrittenParts: z.array(z.strictObject({ path: pathSchema, basis: z.string().max(2048) })).max(64),
  files: z.array(z.strictObject({
    path: pathSchema, sha256: hashSchema, bytes: z.number().int().min(1).max(1024 * 1024),
    frontmatter: z.record(z.string().max(128), z.string().max(4096)),
    origin: z.enum(["preserved-existing-method", "new-authored-component"]),
    provenance: z.record(z.string().max(128), z.string().max(4096)).optional(),
  })).min(1).max(256),
  originCounts: z.record(z.string(), z.number().int().nonnegative()),
});
export type LibraryInventory = z.infer<typeof inventorySchema>;
export interface Library {
  inventory: LibraryInventory;
  identity: string;
  sources: Map<string, Buffer>;
}

export async function regularBytes(path: string): Promise<Buffer> {
  const stat = supportedIdentity(await lstat(path));
  if (!stat.isFile() || stat.nlink !== 1 || (process.platform === 'win32' ? !samePath(await realpath(path), path) : await realpath(path) !== path))
    fail("WORKSPACE_INVALID", "A resource is not an independent regular file without links.");
  return readBounded(path);
}

export async function loadLibrary(root: string): Promise<Library> {
  root = await realpath(root);
  const raw = await regularBytes(join(root, "method-library-inventory.json"));
  const inventory = inventorySchema.parse(JSON.parse(raw.toString("utf8")));
  const paths = inventory.files.map(entry => entry.path);
  const missing = inventory.knownUnwrittenParts.map(entry => entry.path);
  const counts: Record<string, number> = {};
  if (paths.length !== inventory.fileCount || new Set(paths).size !== paths.length ||
      new Set(missing).size !== missing.length || missing.some(path => paths.includes(path)))
    fail("LIBRARY_INVALID", "The library inventory has inconsistent or duplicate resources.");
  const sources = new Map<string, Buffer>();
  for (const entry of inventory.files) {
    counts[entry.origin] = (counts[entry.origin] ?? 0) + 1;
    if (!entry.frontmatter.version || !entry.frontmatter.status)
      fail("LIBRARY_INVALID", "The library inventory lacks authored version or status.");
    const bytes = await regularBytes(resolve(root, entry.path));
    if (bytes.length !== entry.bytes || sha256(bytes) !== entry.sha256)
      fail("LIBRARY_INVALID", "A library source differs from its inventory.");
    const frontmatter = bytes.toString("utf8").split("---")[1];
    for (const key of ["version", "status"]) {
      const actual = frontmatter?.split("\n").find(line => line.startsWith(key + ":"))?.slice(key.length + 1).trim();
      if (actual !== entry.frontmatter[key])
        fail("LIBRARY_INVALID", "A library source differs from its authored metadata.");
    }
    sources.set(entry.path, bytes);
  }
  const keys = new Set([...Object.keys(counts), ...Object.keys(inventory.originCounts)]);
  if ([...keys].some(key => (counts[key] ?? 0) !== inventory.originCounts[key]))
    fail("LIBRARY_INVALID", "The library origin counts are inconsistent.");
  let visited = 0;
  const found: string[] = [];
  async function walk(relative: string) {
    const directory = join(root, relative);
    if ((process.platform === 'win32' ? !samePath(await realpath(directory), directory) : await realpath(directory) !== directory) || !(await lstat(directory)).isDirectory())
      fail("LIBRARY_INVALID", "The library contains a linked directory.");
    const entries = await opendir(directory);
    for await (const entry of entries) {
      if (osMetadata(entry.name)) continue;
      if (++visited > 1024) fail("LIBRARY_INVALID", "The library exceeds its entry limit.");
      const path = relative + "/" + entry.name;
      const stat = await lstat(join(root, path));
      if (stat.isSymbolicLink()) fail("LIBRARY_INVALID", "The library contains a linked resource.");
      if (stat.isDirectory()) await walk(path);
      else if (stat.isFile() && paths.includes(path)) found.push(path);
      else fail("LIBRARY_INVALID", "The library contains an unsupported resource.");
    }
  }
  await walk("methodology");
  if (found.length !== paths.length) fail("LIBRARY_INVALID", "The library is incomplete.");
  for (const path of missing) {
    try {
      await lstat(join(root, path));
      fail("LIBRARY_INVALID", "A resource declared unwritten exists.");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return { inventory, identity: sha256(raw), sources };
}
