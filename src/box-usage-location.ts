import type { BigIntStats } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, isAbsolute } from 'node:path';
import { canonical, pathAncestors, sameIdentity, withinPath } from './platform.js';

/** The two Linux sockets have different suffix budgets. These are byte limits. */
export function boxUsagePathLimits(usage: string, state: string, platform = process.platform) {
  if (platform === 'linux' && (Buffer.byteLength(usage) > 57 || Buffer.byteLength(state) > 43))
    throw Error('Box usage or state path exceeds its Linux socket limit');
}

/** Bind provisioning observations, without creating a folder or claiming its lifetime. */
export async function bindBoxUsageLocation(options: {
  usageDirectory: string; stateDirectory: string; diagnostics: string; packageRoot: string;
  roots: () => Promise<readonly string[] | undefined>;
  temporaryRoots?: readonly string[];
}) {
  const { usageDirectory: usage, stateDirectory: state, diagnostics, packageRoot, roots } = options;
  boxUsagePathLimits(usage, state);
  const temporary = await Promise.all((options.temporaryRoots ??
    [tmpdir(), '/tmp', '/private/tmp', '/var/tmp', '/private/var/tmp']).map(async root => {
      try { return await realpath(root); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return resolve(root); throw error; }
    }));
  const overlap = (a: string, b: string) => withinPath(a, b) || withinPath(b, a);
  async function directory(path: string, privateDirectory = false) {
    if (!isAbsolute(path) || resolve(path) !== path) throw Error('Non-canonical box allocation');
    await canonical(path);
    const stat = await lstat(path, { bigint: true });
    if (!stat.isDirectory() || stat.isSymbolicLink() || process.platform !== 'win32' &&
        (privateDirectory && (stat.uid !== BigInt(process.getuid!()) || !!(stat.mode & 0o077n)) ||
         !privateDirectory && !!(stat.mode & 0o022n) && !(stat.mode & 0o1000n))) throw Error('Unsafe box allocation');
    return stat;
  }
  const observations = new Map<string, BigIntStats>();
  await directory(usage, true); await directory(state, true);
  for (const path of new Set([...pathAncestors(usage), ...pathAncestors(state)]))
    observations.set(path, await directory(path, path === usage || path === state));
  const verify = async () => {
    const observed = await roots();
    if (observed === undefined) throw Error('Box workspace observations unavailable');
    for (const root of [resolve(packageRoot), diagnostics, ...observed]) {
      await canonical(root, true);
      if (overlap(usage, root) || overlap(state, root)) throw Error('Overlapping box allocation');
    }
    if (overlap(usage, state) || temporary.some(root => withinPath(resolve(root), usage) || withinPath(resolve(root), state)))
      throw Error('Temporary or shared box allocation');
    for (const [path, before] of observations)
      if (!sameIdentity(before, await directory(path, path === usage || path === state))) throw Error('Changed box allocation');
  };
  await verify();
  return { check: async (folder: string) => {
    // The family passes the state folder for choice mutations and the usage parent for storage.
    if (folder !== state && !withinPath(usage, folder)) throw Error('Unknown box usage boundary');
    await verify();
  }, verify };
}
