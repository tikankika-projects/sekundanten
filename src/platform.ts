import { withCleanup } from './cleanup.js';
import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, readdir, realpath, rename, unlink, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { publicationTemporary, temporaryName } from './publication-temporary.js';
import { driveUnsupported } from './person-texts.js';
import { OwnWorkError } from './own-work-document.js';
import { DeliveryError } from './errors.js';
import { basisPlatform as basis } from './basis-platform.js';
import { osMetadata } from './os-metadata.js';

export type Platform = NodeJS.Platform;
/** Low-level platform errors retain their existing English wording through explicit basis configuration. */
function platformFailureMessage(code: string) {
  const installed = basis();
  return installed.failureDetail({ code }, { language: 'en', personLanguage: null, personTexts: installed.COMMON_PERSON_TEXTS }).message!;
}
export type Identity = { dev: number | bigint; ino: number | bigint };
export const unsupportedDrive = (error: unknown) => (error as { code?: string } | null)?.code === 'DRIVE_UNSUPPORTED';
export function supportedIdentity<T extends Identity>(identity: T) {
  if (identity.ino === 0 || identity.ino === 0n)
    throw new DeliveryError('DRIVE_UNSUPPORTED', driveUnsupported.sv);
  return identity;
}
/** A name resolved through a held directory descriptor on Linux: procfs follows the descriptor even if a named ancestor changes. */
export const heldPath = (fd: number, name: string) => `/proc/self/fd/${fd}/${name}`;
export const heldDirectoryUnavailable = 'Saving requires access to the held directory through procfs.';
/** Creation never falls back to a name that could resolve through a changed ancestor. */
export async function openInHeldDirectory(directory: FileHandle, name: string, flags: number, mode = 0o600, opener = open) {
  try { return await opener(heldPath(directory.fd, name), flags, mode); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      const held = await directory.stat();
      if (Number(held.nlink) === 0) throw new OwnWorkError('WORKSPACE_BINDING_CHANGED');
      if (held.isDirectory()) throw Object.assign(new OwnWorkError('WRITER_UNAVAILABLE'), { message: heldDirectoryUnavailable });
    }
    throw error;
  }
}

/** Inspect the nearest existing parent too, before any write to a new state or workspace location. */
export async function supportedLocation(pathname: string, platform: Platform = process.platform, inspect = lstat) {
  nativePath(pathname, platform);
  const paths = /^[a-z]:[\\/]/i.test(pathname) ? path.win32 : path;
  for (let current = pathname; ; current = paths.dirname(current)) {
    try { supportedIdentity(await inspect(current, { bigint: true })); return; }
    catch (error) {
      if (!['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '') || paths.dirname(current) === current) throw error;
    }
  }
}
export const sameIdentity = (a: Identity, b: Identity) => a.dev === b.dev && a.ino !== 0n && a.ino !== 0 && b.ino !== 0n && b.ino !== 0 && a.ino === b.ino;
export function pathKey(value: string, platform: Platform = process.platform, paths = platform === 'win32' ? path.win32 : path.posix) {
  const ordinary = nativePath(value, platform);
  const normal = paths.resolve(ordinary);
  return platform === 'win32' ? normal.normalize('NFC').toLowerCase() : normal;
}
export const samePath = (a: string, b: string, platform: Platform = process.platform) => pathKey(a, platform) === pathKey(b, platform);
export function withinPath(root: string, target: string, platform: Platform = process.platform) {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const rel = paths.relative(pathKey(root, platform), pathKey(target, platform));
  return rel !== '..' && !rel.startsWith('..' + paths.sep) && !paths.isAbsolute(rel);
}
export function pathAncestors(value: string, platform: Platform = process.platform) {
  const posixFixture = value.startsWith('/') && !value.startsWith('//');
  const paths = platform === 'win32' && !posixFixture ? path.win32 : path.posix;
  const result = [paths.parse(value).root];
  for (const part of value.slice(result[0]!.length).split(paths.sep).filter(Boolean)) result.push(paths.join(result.at(-1)!, part));
  return result;
}
export function nativePath(value: string, platform: Platform = process.platform) {
  if (platform !== 'win32') return value;
  const extended = /^[\\/]{2}[?.][\\/]/.test(value), paths = filesystemPaths(value, platform);
  const full = paths.resolve(value);
  const code = /^[\\/]{2}/.test(value) && !extended ? 'UNC_UNSUPPORTED'
    : extended || full.length > 260 || full.slice(paths.parse(full).root.length).split(/[\\/]/).some(part => part.length > 255) ? 'PATH_LIMIT' : undefined;
  if (code) throw new DeliveryError(code, platformFailureMessage(code));
  return value;
}
// POSIX fixture paths stay usable when the Windows policy is injected.
const filesystemPaths = (value: string, platform: Platform) => platform === 'win32' && /^[a-z]:[\\/]/i.test(value) ? path.win32 : path;
async function filesystemStat(pathname: string, platform: Platform) {
  nativePath(pathname, platform);
  try { return supportedIdentity(await lstat(pathname, { bigint: true })); }
  catch (error) { if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return null; throw error; }
}
async function canonicalEntry(pathname: string, stat: Identity, platform: Platform, inspect = lstat, canonical = realpath) {
  const paths = filesystemPaths(pathname, platform), ordinary = paths.resolve(pathname);
  const resolved = String(await canonical(pathname));
  if (!samePath(paths.dirname(resolved), String(await canonical(paths.dirname(ordinary))), platform))
    throw Object.assign(new Error('A path component redirects the selected location.'), { code: 'UNSAFE_PATH' });
  if (!samePath(resolved, ordinary, platform)) {
    const target = supportedIdentity(await inspect(resolved, { bigint: true }));
    if (target.isSymbolicLink() || !sameIdentity(stat, target))
      throw Object.assign(new Error('A path component redirects the selected location.'), { code: 'UNSAFE_PATH' });
  }
}
async function noLinks(pathname: string, platform: Platform, missingLeaf = false) {
  if (platform !== 'win32') return;
  const paths = filesystemPaths(pathname, platform), chain: string[] = [];
  for (let current = pathname; ; current = paths.dirname(current)) {
    chain.push(current); if (paths.dirname(current) === current) break;
  }
  for (const current of chain.reverse()) {
    const stat = await filesystemStat(current, platform);
    if (current === pathname && !stat && missingLeaf) continue;
    if (!stat || stat.isSymbolicLink() || current !== pathname && !stat.isDirectory())
      throw Object.assign(new Error('A path component redirects the selected location.'), { code: 'UNSAFE_PATH' });
    await canonicalEntry(current, stat, platform);
  }
}
async function directory(pathname: string, platform: Platform) {
  await noLinks(pathname, platform);
  const stat = await filesystemStat(pathname, platform);
  if (!stat?.isDirectory() || stat.isSymbolicLink())
    throw new Error('Directory identity changed.');
  await canonicalEntry(pathname, stat, platform);
  return { path: pathname, dev: stat.dev, ino: stat.ino };
}
async function still(guards: (Identity & { path: string })[], platform: Platform) {
  for (const guard of guards) if (!sameIdentity(guard, await directory(guard.path, platform))) throw new Error('Directory identity changed.');
}
export async function retryFilesystem<T>(action: () => Promise<T>, platform: Platform = process.platform,
  pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))) {
  for (let attempt = 0; ; attempt++) {
    try { return await action(); }
    catch (error) {
      if (platform !== 'win32' || attempt >= 4 || !['EACCES', 'EPERM', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      await pause(20 * (attempt + 1));
    }
  }
}
export async function openFile(pathname: string, flags: string | number, mode?: number,
  platform: Platform = process.platform, opener = open, pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))) {
  return retryFilesystem(() => opener(nativePath(pathname, platform), flags, mode), platform, pause);
}
export async function unlinkFile(pathname: string, platform: Platform = process.platform, remove = unlink,
  pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))) {
  return retryFilesystem(() => remove(nativePath(pathname, platform)), platform, pause);
}
export async function removeTemporary(pathname: string, identity?: Identity, platform: Platform = process.platform) {
  try {
    await unlinkFile(pathname, platform, async name => {
      if (platform === 'win32') {
        if (!identity) return;
        const current = supportedIdentity(await lstat(name, { bigint: true }));
        if (!current.isFile() || current.isSymbolicLink() || ![1n, 2n].includes(current.nlink) ||
            !sameIdentity(await pathHandleStat(pathname, false, platform, lstat, open, true), identity)) return;
      }
      await unlink(name);
    });
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}
export function openFlags(base: number, platform: Platform = process.platform, flags: Readonly<Record<string, number | undefined>> = constants, allComponents = false) {
  // Node does not export Darwin's SDK O_NOFOLLOW_ANY constant.
  let value = base;
  for (const flag of [platform === 'darwin' && allComponents ? 0x20000000 : flags.O_NOFOLLOW, flags.O_NONBLOCK]) if (typeof flag === 'number') value |= flag;
  return value;
}
export function creationFlags(base: number, allComponents = false, platform: Platform = process.platform) {
  const noFollow = platform === 'darwin' && allComponents ? 0x20000000 : constants.O_NOFOLLOW;
  return typeof noFollow === 'number' ? base | noFollow : base;
}
export const directoryFlags = (platform: Platform = process.platform) => creationFlags(constants.O_RDONLY | (typeof constants.O_DIRECTORY === 'number' ? constants.O_DIRECTORY : 0), true, platform);
export const reservedName = (name: string) => !basis().windowsName(name);
export function storedBase(name: string, fallback = 'Material', platform: Platform = process.platform) {
  // Keep authored letters and punctuation; remove filename hazards, hidden prefixes and illegal suffixes.
  const normal = name.replace(/[\p{Cf}\p{Cs}]/gu, '').normalize('NFC').replace(/[<>:"/\\|?*\p{Cc}]/gu, ' ').replace(/^[. ]+|[. ]+$/g, '');
  let base = '';
  for (const character of Array.from(normal).slice(0, 100)) {
    if (Buffer.byteLength(base + character) > 240) break;
    base += character;
  }
  if (/\S$/u.test(base) && /^\S/u.test(normal.slice(base.length))) {
    const prefix = Array.from(base);
    // Search indices length - 30 through length - 1, counting Unicode code points.
    for (let index = prefix.length - 1; index >= Math.max(0, prefix.length - 30); index--) {
      if (/\s/u.test(prefix[index]!)) {
        base = prefix.slice(0, index).join('');
        break;
      }
    }
  }
  let previous;
  do {
    previous = base;
    base = base.replace(/^(?:~\$)+/, '').replace(/^[. ]+|[. ]+$/g, '');
  } while (base !== previous);
  base ||= fallback;
  return platform === 'win32' && reservedName(base) ? 'file ' + base : base;
}
export function validStoredSegment(name: string, platform: Platform = process.platform) {
  return !!name && name !== '.' && name !== '..' && (platform !== 'win32' ||
    !/[<>:"/\\|?*\u0000-\u001f]/.test(name) && !reservedName(name));
}
/** A cloud placeholder is admissible when it is readable and does not redirect the expected path. */
export async function verifyComponent(pathname: string,
  adapters: { platform?: Platform; inspect?: typeof lstat; canonical?: typeof realpath } = {}) {
  nativePath(pathname, adapters.platform ?? process.platform);
  const stat = supportedIdentity(await (adapters.inspect ?? lstat)(pathname, { bigint: true }));
  if (stat.isSymbolicLink())
    throw Object.assign(new Error('A path component redirects the selected location.'), { code: 'UNSAFE_PATH' });
  if ((adapters.platform ?? process.platform) === 'win32')
    await canonicalEntry(pathname, stat, 'win32', adapters.inspect ?? lstat, adapters.canonical ?? realpath);
  else if (!samePath(String(await (adapters.canonical ?? realpath)(pathname)), pathname, adapters.platform ?? process.platform))
    throw Object.assign(new Error('A path component redirects the selected location.'), { code: 'UNSAFE_PATH' });
  return stat;
}
/** Exclude only SEK's matching same-folder publication temporary from the link count.
 * The destination is already complete between link and unlink; arbitrary extra links remain refused.
 */
export async function independentFile(pathname: string, stat: BigIntStats, inspect = lstat, platform: Platform = process.platform) {
  supportedIdentity(stat);
  if (!stat.isFile() || stat.isSymbolicLink()) return false;
  if (stat.nlink === 1n) return true;
  if (platform !== 'win32') return false;
  const paths = filesystemPaths(pathname, platform);
  if (stat.nlink !== 2n || temporaryName(paths.basename(pathname))) return false;
  for (const name of await readdir(paths.dirname(pathname))) {
    if (!publicationTemporary(name, paths.basename(pathname))) continue;
    const temporary = await inspect(paths.join(paths.dirname(pathname), name), { bigint: true }).catch(error => {
      if (error.code === 'ENOENT') return undefined; throw error;
    });
    if (temporary) supportedIdentity(temporary);
    if (temporary?.isFile() && !temporary.isSymbolicLink() && sameIdentity(temporary, stat)) return true;
  }
  // Unlink may have completed after the caller's stat but before enumeration.
  const current = supportedIdentity(await inspect(pathname, { bigint: true }));
  return current.isFile() && !current.isSymbolicLink() && current.nlink === 1n && sameIdentity(current, stat);
}
/** Handle identities are exact and known; Windows path metadata has a different device representation. */
function handleIdentity(stat: BigIntStats) {
  supportedIdentity(stat);
  if (typeof stat.dev !== 'bigint' || typeof stat.ino !== 'bigint' || stat.dev === 0n || stat.ino === 0n)
    throw Object.assign(new Error('A known handle identity is required.'), { code: 'UNSAFE_FILE' });
  return stat;
}
/** Inspect path metadata around a read-only handle; directory guards themselves keep path identities. */
export async function pathHandleStat(pathname: string, folder = false, platform: Platform = process.platform,
  inspect = lstat, opener = open, publication = false) {
  const valid = async (stat: BigIntStats) => {
    supportedIdentity(stat);
    if (typeof stat.ino !== 'bigint' || stat.ino === 0n || stat.isSymbolicLink() ||
        !(folder ? stat.isDirectory() : publication
          ? stat.isFile() && [1n, 2n].includes(stat.nlink) && temporaryName(filesystemPaths(pathname, platform).basename(pathname))
          : await independentFile(pathname, stat, inspect, platform)))
      throw Object.assign(new Error('An independent entry is required.'), { code: 'UNSAFE_FILE' });
  };
  await noLinks(pathname, platform); await valid(await inspect(pathname, { bigint: true }));
  const handle = await openFile(pathname, openFlags(constants.O_RDONLY, platform), undefined, platform, opener);
  return withCleanup(async () => {
    const held = handleIdentity(await handle.stat({ bigint: true }));
    if (folder ? !held.isDirectory() : !held.isFile() || ![1n, 2n].includes(held.nlink))
      throw Object.assign(new Error('An independent entry is required.'), { code: 'UNSAFE_FILE' });
    await noLinks(pathname, platform); await valid(await inspect(pathname, { bigint: true }));
    return held;
  }, () => handle.close());
}
export async function verifyRegular(pathname: string, handle: FileHandle, inspect = lstat, platform: Platform = process.platform, opener = open) {
  if (platform !== 'win32') {
    const [named, held] = await Promise.all([inspect(pathname, { bigint: true }), handle.stat({ bigint: true })]);
    supportedIdentity(named); supportedIdentity(held);
    if (!sameIdentity(named, held) || !await independentFile(pathname, named, inspect, platform) || !await independentFile(pathname, held, inspect, platform))
      throw Object.assign(new Error('An independent regular file is required.'), { code: 'UNSAFE_FILE' });
    return held;
  }
  const held = supportedIdentity(await handle.stat({ bigint: true }));
  handleIdentity(held);
  const named = await pathHandleStat(pathname, false, platform, inspect, opener);
  if (!sameIdentity(named, held) || !held.isFile() || held.isSymbolicLink() || held.nlink !== named.nlink)
    throw Object.assign(new Error('An independent regular file is required.'), { code: 'UNSAFE_FILE' });
  return named;
}
export async function openRegular(pathname: string, writable = false, allComponents = false,
  adapters: { platform?: Platform; flags?: Readonly<Record<string, number | undefined>>; inspect?: typeof lstat; opener?: typeof open } = {}) {
  const inspect = adapters.inspect ?? lstat, platform = adapters.platform ?? process.platform;
  nativePath(pathname, platform);
  const before = supportedIdentity(await inspect(pathname, { bigint: true }));
  if (!await independentFile(pathname, before, inspect, platform)) throw Object.assign(new Error('An independent regular file is required.'), { code: 'UNSAFE_FILE' });
  const identity = platform === 'win32' ? await pathHandleStat(pathname, false, platform, inspect, adapters.opener ?? open) : before;
  const flags = openFlags(writable ? constants.O_RDWR : constants.O_RDONLY, platform, adapters.flags ?? constants, allComponents);
  const handle = await (adapters.opener ? adapters.opener(pathname, flags) : openFile(pathname, flags, undefined, platform));
  try { if (!sameIdentity(identity, await verifyRegular(pathname, handle, inspect, platform, adapters.opener ?? open))) throw new Error('File identity changed.'); return handle; }
  catch (error) { return withCleanup(async () => { throw error; }, () => handle.close()); }
}
const directoryRefusals = new Set(['EPERM', 'EISDIR', 'EACCES']);
export async function synchroniseDirectory(pathname: string, platform: Platform = process.platform, opener = open, identityOpener = open) {
  nativePath(pathname, platform);
  let handle: FileHandle | undefined;
  if (platform === 'win32') {
    const before = await directory(pathname, platform);
    const refused = (error: unknown) => directoryRefusals.has((error as NodeJS.ErrnoException).code ?? '');
    return withCleanup(async () => {
      try { handle = await opener(pathname, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)); }
      catch (error) { if (!refused(error)) throw error; await still([before], platform); return; }
      const held = handleIdentity(await handle.stat({ bigint: true }));
      const current = await pathHandleStat(pathname, true, platform, lstat, identityOpener);
      if (!held.isDirectory() || !sameIdentity(current, held)) throw new Error('Directory identity changed.');
      await still([before], platform);
      try { await handle.sync(); }
      catch (error) { if (!refused(error)) throw error; await still([before], platform); }
    }, async () => { await handle?.close(); });
  }
  return withCleanup(async () => {
    handle = await opener(pathname, constants.O_RDONLY); await handle.sync();
  }, async () => { await handle?.close(); });
}
export async function flushFile(pathname: string, platform: Platform = process.platform, opener = openRegular) {
  nativePath(pathname, platform);
  const handle = await opener(pathname, platform === 'win32', false, { platform });
  return withCleanup(async () => { await handle.sync(); await verifyRegular(pathname, handle, lstat, platform); }, () => handle.close());
}
export async function replaceFile(from: string, to: string, platform: Platform = process.platform, move = rename,
  pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms)), before = async () => {}) {
  nativePath(from, platform); nativePath(to, platform);
  if (platform !== 'win32') return move(nativePath(from, platform), nativePath(to, platform));
  const paths = filesystemPaths(from, platform), destinationPaths = filesystemPaths(to, platform);
  const regular = async (pathname: string) => {
    if (osMetadata(filesystemPaths(pathname, platform).basename(pathname), platform))
      throw Object.assign(new Error('An independent regular file is required.'), { code: 'UNSAFE_FILE' });
    await noLinks(pathname, platform);
    const stat = await filesystemStat(pathname, platform);
    if (!stat || !stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n)
      throw Object.assign(new Error('An independent regular file is required.'), { code: 'UNSAFE_FILE' });
    return supportedIdentity(stat);
  };
  const identity = await regular(from);
  const guards = await Promise.all([directory(paths.dirname(from), platform), directory(destinationPaths.dirname(to), platform)]);
  for (let attempt = 0; ; attempt++) {
    await before(); await still(guards, platform);
    if (!sameIdentity(identity, await regular(from))) throw new Error('File identity changed.');
    await noLinks(to, platform, true);
    if (await filesystemStat(to, platform)) await regular(to);
    try { return await move(nativePath(from, platform), nativePath(to, platform)); }
    catch (error) {
      if (!['EBUSY', 'EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      if (attempt === 3) throw new DeliveryError('FILE_OPEN', platformFailureMessage('FILE_OPEN'));
      await pause(10 * 2 ** attempt);
    }
  }
}

/** Check the selected path or its nearest existing ancestor without following an alias. */
export async function canonical(value: unknown, mayBeAbsent = false): Promise<string> {
  if (typeof value !== 'string' || !path.isAbsolute(value) || path.resolve(value) !== value) throw Error();
  for (let current = value; ; current = path.dirname(current)) {
    try { if (!samePath(await realpath(current), current)) throw Error(); return value; }
    catch (error) {
      if (!mayBeAbsent || (error as NodeJS.ErrnoException).code !== 'ENOENT' || path.dirname(current) === current) throw error;
    }
  }
}
