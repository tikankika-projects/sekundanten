import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

export const metadataWriter = `sekundanten ${JSON.parse(readFileSync(new URL('./build.json', import.meta.url), 'utf8')).version}`;
export function metadataBlock<O extends 'system' | 'unknown', A extends 'teacher' | 'learner' | 'system'>(origin: O, actor: A, operation: string, at: string) {
  return { id: randomUUID(), origin, actor, operation, updated: at, created: at, metadata: 1 as const,
    writer: metadataWriter, normalisation: 'none' as const };
}
export async function methodMetadataVersion(packageRoot: string) {
  return z.object({ release: z.string().min(1) }).parse(JSON.parse(await readFile(join(packageRoot, 'method-manifest.json'), 'utf8'))).release;
}
/** JCS for this deliberately bounded shape: string-only objects with ASCII keys, sorted paths and no optional fields. */
export function methodManifest(version: string, copies: { path: string; sha256: string }[]) {
  const inventory = [...copies].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
    .map(({ path, sha256 }) => ({ path, sha256 }));
  return { id: randomUUID(), bundle: { id: 'sekundanten-method', version,
    sourceSha256: createHash('sha256').update(JSON.stringify(inventory)).digest('hex') },
  files: copies.map(({ path }) => ({ id: randomUUID(), path })) };
}
