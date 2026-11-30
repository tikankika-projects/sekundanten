import { withCleanup } from './cleanup.js';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, open, realpath, rename, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { supportedIdentity, creationFlags, directoryFlags, heldPath, openInHeldDirectory, nativePath, pathAncestors, openFile, pathHandleStat, removeTemporary, replaceFile, sameIdentity, synchroniseDirectory, verifyComponent, verifyRegular, type Identity } from './platform.js';
import { OwnWorkError } from './own-work-document.js';
import { publicationName } from './publication-temporary.js';
import { completePublicationUnavailable } from './person-texts.js';
export { temporaryName } from './publication-temporary.js';

type Options = { replace?: boolean; verify?: () => Promise<void>; renamed?: () => void; move?: typeof replaceFile;
  published?: (identity: Identity) => void; allComponents?: boolean; synchronise?: () => Promise<void>; temporarySuffix?: string };
async function publishExclusive(path: string, bytes: Buffer, options: Options) {
  const parent = dirname(path), name = publicationName(basename(path), randomUUID());
  const before = process.platform === 'linux' ? await verifyComponent(parent) : undefined;
  const directory = before ? await open(parent, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW) : undefined;
  let identity: Identity | undefined;
  const temporary = directory ? heldPath(directory.fd, name) : join(parent, name);
  const destination = directory ? heldPath(directory.fd, basename(path)) : nativePath(path);
  const verify = async () => {
    await options.verify?.();
    if (directory) {
      const held = supportedIdentity(await directory.stat({ bigint: true }));
      if (!held.isDirectory() || !sameIdentity(before!, held) || !sameIdentity(held, await verifyComponent(parent)))
        throw new OwnWorkError('WORKSPACE_BINDING_CHANGED');
    }
  };
  const cleanup = async () => {
    if (!identity) return;
    const current = await lstat(temporary, { bigint: true }).catch(error => { if (error.code === 'ENOENT') return undefined; throw error; });
    if (current) supportedIdentity(current);
    if (current?.isFile() && [1n, 2n].includes(current.nlink) && sameIdentity(identity, process.platform === 'win32'
      ? await pathHandleStat(temporary, false, process.platform, lstat, open, true) : current)) await removeTemporary(temporary, identity);
  };
  return withCleanup(async () => withCleanup(async () => {
    await verify();
    const output = directory
      ? await openInHeldDirectory(directory, name, creationFlags(constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, options.allComponents))
      : await openFile(temporary, creationFlags(constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, options.allComponents), 0o600);
    await withCleanup(async () => {
      identity = supportedIdentity(await output.stat({ bigint: true }));
      await verify(); await verifyRegular(temporary, output);
      await output.writeFile(bytes); await output.sync();
      await verifyRegular(temporary, output); await verify();
    }, () => output.close());
    try { await link(nativePath(temporary), destination); }
    catch (error) {
      if (['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EPERM', 'EINVAL', 'EXDEV'].includes((error as NodeJS.ErrnoException).code ?? ''))
        throw Object.assign(new OwnWorkError('WRITER_UNAVAILABLE'), { message: completePublicationUnavailable.sv, personTexts: completePublicationUnavailable });
      throw error;
    }
    options.published?.(identity!); options.renamed?.();
    await cleanup(); await verify();
    await (options.synchronise ? options.synchronise() : directory ? directory.sync() : synchroniseDirectory(parent));
  }, cleanup), async () => { await directory?.close(); });
}
/** A hard link publishes complete bytes atomically without replacing a concurrent creator. */
export async function publishFile(path: string, bytes: Buffer, options: Options = {}) {
  if (options.temporarySuffix !== undefined && !/^[A-Za-z0-9_-]+$/.test(options.temporarySuffix))
    throw new Error('A publication temporary suffix must be a plain filename suffix.');
  const temporaryName = () => `.pending-${randomUUID()}${options.temporarySuffix ? '-' + options.temporarySuffix : ''}`;
  const cleanupReplacement = async (temporary: string, identity: Identity | undefined) => {
    if (options.temporarySuffix) {
      if (!identity) return;
      const current = await lstat(temporary, { bigint: true }).catch(error => {
        if (error.code === 'ENOENT') return undefined; throw error;
      });
      if (!current?.isFile() || current.isSymbolicLink() || current.nlink !== 1n || !sameIdentity(identity, current) ||
          process.platform !== 'win32' && (current.uid !== BigInt(process.getuid!()) || current.mode & 0o077n)) return;
    }
    await unlink(temporary);
  };
  if (!options.replace) return publishExclusive(path, bytes, options);
  if (process.platform === 'linux') {
    const parent = dirname(path), before = await verifyComponent(parent);
    const directory = await open(parent, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    let temporary: string | undefined;
    let temporaryIdentity: Identity | undefined;
    return withCleanup(async () => {
      const held = supportedIdentity(await directory.stat({ bigint: true }));
      const verify = async () => {
        await options.verify?.();
        if (!held.isDirectory() || !sameIdentity(before, held) || !sameIdentity(held, await verifyComponent(parent)))
          throw new OwnWorkError('WORKSPACE_BINDING_CHANGED');
      };
      await verify();
      const destination = heldPath(directory.fd, basename(path));
      temporary = heldPath(directory.fd, temporaryName());
      const output = await openInHeldDirectory(directory, basename(temporary), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW);
      await withCleanup(async () => {
        if (options.temporarySuffix) temporaryIdentity = supportedIdentity(await output.stat({ bigint: true }));
        await verify();
        if (options.temporarySuffix) await verifyRegular(temporary!, output);
        await output.writeFile(bytes); await output.sync();
        if (options.temporarySuffix) await verifyRegular(temporary!, output);
        await verify();
      }, () => output.close());
      await rename(temporary, destination); temporary = undefined;
      options.renamed?.();
      await verify();
      await (options.synchronise ? options.synchronise() : directory.sync());
    }, async () => {
      try { if (temporary) await cleanupReplacement(temporary, temporaryIdentity); }
      finally { await directory.close(); }
    });
  }
  if (process.platform !== 'win32') {
    const temporary = join(dirname(path), temporaryName());
    let temporaryIdentity: Identity | undefined;
    try {
      await options.verify?.();
      const output = await open(temporary, creationFlags(constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, options.allComponents), 0o600);
      try {
        if (options.temporarySuffix) temporaryIdentity = supportedIdentity(await output.stat({ bigint: true }));
        await options.verify?.(); await verifyRegular(temporary, output);
        await output.writeFile(bytes); await output.sync();
        await verifyRegular(temporary, output); await options.verify?.();
      } finally { await output.close(); }
      await options.verify?.();
      await rename(temporary, path);
      options.renamed?.();
      await options.verify?.();
      await (options.synchronise ? options.synchronise() : synchroniseDirectory(dirname(path)));
    } finally { if (temporary) await (async () => { await options.verify?.(); await cleanupReplacement(temporary, temporaryIdentity); })().catch(() => undefined); }
    return;
  }

  const temporary = join(dirname(path), options.temporarySuffix ? temporaryName() : publicationName(basename(path), randomUUID()));
  let temporaryIdentity: Identity | undefined;
  const cleanup = () => removeTemporary(temporary, temporaryIdentity);
  return withCleanup(async () => {
    await options.verify?.();
    const output = await openFile(temporary, creationFlags(constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, options.allComponents), 0o600);
    await withCleanup(async () => {
      temporaryIdentity = supportedIdentity(await output.stat({ bigint: true }));
      await verifyRegular(temporary, output); await options.verify?.();
      await output.writeFile(bytes); await output.sync();
      await verifyRegular(temporary, output); await options.verify?.();
    }, () => output.close());
    await options.verify?.();
    await (options.move ?? replaceFile)(temporary, path, process.platform, undefined, undefined, options.verify);
    options.published?.(temporaryIdentity!);
    options.renamed?.();
    await cleanup();
    await options.verify?.();
    await (options.synchronise ? options.synchronise() : synchroniseDirectory(dirname(path)));
  }, cleanup);
}

/** Hold and check every ancestor, as the material writer does. Darwin creation uses
 * O_NOFOLLOW_ANY; Linux publication resolves from the held parent. A named Darwin
 * rename still has the material writer's same-user check-to-rename window.
 */
export async function publishGuardedFile(path: string, bytes: Buffer, options: Options = {}) {
  const handles: Awaited<ReturnType<typeof open>>[] = [];
  const guards: { path: string; identity: Identity; handle: Awaited<ReturnType<typeof open>> }[] = [];
  const verify = async () => {
    await options.verify?.();
    for (const guard of guards) {
      const named = await verifyComponent(guard.path), held = supportedIdentity(await guard.handle.stat({ bigint: true }));
      if (!named.isDirectory() || !held.isDirectory() || !sameIdentity(named, guard.identity) || !sameIdentity(held, guard.identity) ||
          process.platform !== 'win32' && await realpath(guard.path) !== guard.path) throw new OwnWorkError('WORKSPACE_BINDING_CHANGED');
    }
  };
  return withCleanup(async () => {
    for (const ancestor of pathAncestors(dirname(path))) {
      const identity = await verifyComponent(ancestor);
      // Windows guards use path metadata; its handle device representation differs.
      if (process.platform === 'win32') continue;
      const handle = await open(ancestor, directoryFlags()); handles.push(handle);
      guards.push({ path: ancestor, identity, handle });
    }
    await verify();
    return publishFile(path, bytes, { ...options, allComponents: true, verify });
  }, async () => { for (const handle of handles.reverse()) await handle.close(); });
}
