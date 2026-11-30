import { randomUUID } from 'node:crypto';
import { link, lstat, open } from 'node:fs/promises';
import { join } from 'node:path';
import { withCleanup } from './cleanup.js';
import { OwnWorkError } from './own-work-document.js';
import { publishFile } from './publication.js';
import { nativePath, pathHandleStat, removeTemporary, sameIdentity, supportedIdentity, verifyComponent, type Identity } from './platform.js';

/** After confirmed setup only: exercise complete exclusive publication inside the existing private system folder. */
export async function probePublication(directory: string, verify: () => Promise<void>) {
  const parent = await verifyComponent(directory), path = join(directory, `.pending-${randomUUID()}`);
  let identity: Identity | undefined;
  const stable = async () => {
    await verify();
    const current = await verifyComponent(directory);
    if (!current.isDirectory() || !sameIdentity(parent, current)) throw new OwnWorkError('WORKSPACE_BINDING_CHANGED');
  };
  await withCleanup(async () => {
    await publishFile(path, Buffer.alloc(0), { allComponents: true, verify: stable, published: value => { identity = value; } });
    // The same occupied destination must refuse rather than replace an entry.
    try { await link(nativePath(path), nativePath(path)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') return; throw error; }
    throw new OwnWorkError('WRITER_UNAVAILABLE');
  }, async () => {
    if (!identity) return;
    await stable();
    const current = supportedIdentity(await lstat(path, { bigint: true }));
    const observed = process.platform === 'win32' ? await pathHandleStat(path, false, process.platform, lstat, open, true) : current;
    if (!current.isFile() || ![1n, 2n].includes(current.nlink) || !sameIdentity(identity, observed)) throw new OwnWorkError('WORKSPACE_BINDING_CHANGED');
    await removeTemporary(path, identity);
  });
}
