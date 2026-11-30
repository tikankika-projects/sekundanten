import type { BigIntStats } from 'node:fs';
import { lstat, open, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { OwnWorkError } from './own-work-document.js';
import { publicationTemporary, temporaryName } from './publication-temporary.js';
import { pathHandleStat, sameIdentity, supportedIdentity, verifyComponent } from './platform.js';

/** Prove the exact two-link publication pair; arbitrary hard links are never admitted. */
export async function publicationPair(name: string, names: string[], pathFor: (name: string) => Promise<string>, stat: BigIntStats, visibleOnly = false) {
  supportedIdentity(stat);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 2n || !name.startsWith('.p-') || !temporaryName(name)) return undefined;
  for (const destination of names) if (destination !== name && publicationTemporary(name, destination) &&
    (!visibleOnly || !destination.startsWith('.') && destination.endsWith('.md'))) {
    const peer = await lstat(await pathFor(destination), { bigint: true }).catch(error => { if (error.code === 'ENOENT') return undefined; throw error; });
    if (peer?.isFile() && !peer.isSymbolicLink() && peer.nlink === 2n && sameIdentity(stat, supportedIdentity(peer))) {
      if (process.platform === 'win32' && !sameIdentity(
        await pathHandleStat(await pathFor(name), false, process.platform, lstat, open, true),
        await pathHandleStat(await pathFor(destination)))) continue;
      return stat;
    }
  }
  return undefined;
}

/** Read-only preflight before consulting native document or journal metadata. */
export async function hasVisiblePublicationPair(directory: string) {
  const before = await verifyComponent(directory), names = await readdir(directory);
  const pathFor = async (name: string) => join(directory, name);
  let found = false;
  for (const name of names) if (name.startsWith('.p-') && temporaryName(name)) {
    const stat = await lstat(await pathFor(name), { bigint: true }).catch(error => { if (error.code === 'ENOENT') return undefined; throw error; });
    if (stat && await publicationPair(name, names, pathFor, stat, true)) { found = true; break; }
  }
  if (!before.isDirectory() || !sameIdentity(before, await verifyComponent(directory))) throw new OwnWorkError('WORKSPACE_BINDING_CHANGED');
  return found;
}
