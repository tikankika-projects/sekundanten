import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, type FileHandle } from 'node:fs/promises';
import { dirname } from 'node:path';
import { DeliveryError } from './errors.js';
import { OwnWorkError } from './own-work-document.js';
import { driveUnsupported } from './person-texts.js';
import { pathAncestors, sameIdentity, supportedIdentity, verifyComponent } from './platform.js';
import type { LockRelease } from './python-lock.js';

// Win32 only: libuv's UV_FS_O_EXLOCK, an implementation detail undocumented in Node's fs API.
export const win32ExclusiveOpen = 0x10000000;
export const windowsLockFlags = () => constants.O_RDWR | constants.O_CREAT | win32ExclusiveOpen;
export type WindowsNodeLockOptions = {
  platform?: NodeJS.Platform;
  opener?: typeof open;
  inspect?: (pathname: string, options: { bigint: true }) => Promise<BigIntStats>;
  component?: (pathname: string) => Promise<BigIntStats>;
  now?: () => number;
  pause?: (ms: number) => Promise<unknown>;
};

function regular(stat: BigIntStats) {
  supportedIdentity(stat);
  if (typeof stat.ino !== 'bigint' || !stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n)
    throw new OwnWorkError('WRITER_UNAVAILABLE');
  return stat;
}
function unavailable(error: unknown) {
  if ((error as { code?: string })?.code === 'DRIVE_UNSUPPORTED') return new DeliveryError('DRIVE_UNSUPPORTED', driveUnsupported.sv);
  return error instanceof OwnWorkError ? error : new OwnWorkError('WRITER_UNAVAILABLE');
}

/** One persistent share-denying handle; capability is checked on this file on every acquisition. */
export async function acquireWindowsNodeLock(pathname: string, deadline: number, options: WindowsNodeLockOptions = {}): Promise<LockRelease> {
  if ((options.platform ?? process.platform) !== 'win32') throw new OwnWorkError('WRITER_UNAVAILABLE');
  const now = options.now ?? Date.now, opener = options.opener ?? open;
  const inspect = options.inspect ?? ((name, flags) => lstat(name, flags));
  const component = options.component ?? (name => verifyComponent(name, { platform: 'win32' }));
  const pause = options.pause ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
  let expired = false, handedOver = false, handle: FileHandle | undefined;
  let timeoutCode = 'WRITER_BUSY';
  const closes = new WeakMap<FileHandle, Promise<void>>();
  const close = (owned: FileHandle) => {
    let closing = closes.get(owned);
    if (!closing) { closing = Promise.resolve().then(() => owned.close()); closes.set(owned, closing); }
    return closing;
  };
  const expiry = () => new OwnWorkError(timeoutCode);
  const acquire = async () => {
    let primary: unknown;
    try {
      const guards = await Promise.all(pathAncestors(dirname(pathname), 'win32').map(async name => {
        const stat = await component(name);
        if (!stat.isDirectory() || stat.isSymbolicLink()) throw new OwnWorkError('WRITER_UNAVAILABLE');
        return { name, stat };
      }));
      const binding = async () => {
        for (const guard of guards) {
          const current = await component(guard.name);
          if (!current.isDirectory() || current.isSymbolicLink() || !sameIdentity(current, guard.stat)) throw new OwnWorkError('WRITER_UNAVAILABLE');
        }
      };
      let observed: BigIntStats | undefined, permissionFailures = 0;
      while (!expired && now() < deadline) {
        const named = await inspect(pathname, { bigint: true }).catch(error => {
          if (error.code === 'ENOENT') return undefined;
          throw error;
        });
        if (named) {
          regular(named);
          if (observed && observed.ino !== named.ino) throw new OwnWorkError('WRITER_UNAVAILABLE');
          observed ??= named;
        } else if (observed) throw new OwnWorkError('WRITER_UNAVAILABLE');
        if (expired || now() >= deadline) throw expiry();
        try { handle = await opener(pathname, windowsLockFlags(), 0o600); break; }
        catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if ((code === 'EPERM' || code === 'EACCES') && permissionFailures++ < 3) timeoutCode = 'WRITER_UNAVAILABLE';
          else if (code !== 'EBUSY') throw new OwnWorkError('WRITER_UNAVAILABLE');
          await pause(Math.min(code === 'EBUSY' ? 20 : 20 * permissionFailures, Math.max(0, deadline - now())));
        }
      }
      if (!handle || expired || now() >= deadline) throw expiry();
      const owned = handle;
      const identity = async () => {
        // As a precaution, compare lock inodes only: native probe device numbers agreed.
        // Ancestors retain full device/inode binding; the lock name matches by non-zero inode.
        const [named, held] = await Promise.all([inspect(pathname, { bigint: true }), owned.stat({ bigint: true })]);
        regular(named); regular(held);
        if (named.ino !== held.ino || observed && observed.ino !== held.ino) throw new OwnWorkError('WRITER_UNAVAILABLE');
        return held.ino;
      };
      const inode = await identity();
      let second: FileHandle | undefined;
      try {
        second = await opener(pathname, windowsLockFlags(), 0o600);
        throw new OwnWorkError('WRITER_UNAVAILABLE');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EBUSY') throw new OwnWorkError('WRITER_UNAVAILABLE');
      } finally { if (second) await close(second); }
      await binding();
      if (await identity() !== inode) throw new OwnWorkError('WRITER_UNAVAILABLE');
      if (expired || now() >= deadline) throw expiry();
      let held = true, releasing: Promise<void> | undefined;
      const release = (() => {
        held = false;
        return releasing ??= close(owned).catch(() => { throw new OwnWorkError('WRITER_UNAVAILABLE', 'unknown'); });
      }) as LockRelease;
      release.verify = async () => {
        try {
          if (!held || await identity() !== inode) throw new OwnWorkError('WRITER_UNAVAILABLE');
          await binding();
          if (!held) throw new OwnWorkError('WRITER_UNAVAILABLE');
        } catch (error) { throw Object.assign(unavailable(error), { effect: 'unknown' }); }
      };
      handedOver = true;
      return release;
    } catch (error) { primary = unavailable(error); throw primary; }
    finally {
      if (!handedOver && handle) {
        try { await close(handle); } catch { if (!primary) throw new OwnWorkError('WRITER_UNAVAILABLE'); }
      }
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([acquire(), new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        expired = true;
        if (!handedOver && handle) void close(handle).catch(() => undefined);
        reject(expiry());
      }, Math.max(0, deadline - now()));
    })]);
  } finally { if (timer) clearTimeout(timer); }
}
