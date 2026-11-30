import { constants } from 'node:fs';
import { lstat, mkdtemp, open, realpath, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { spawn } from 'node:child_process';
import { OwnWorkError } from './own-work-document.js';
import { DeliveryError } from './errors.js';
import { driveUnsupported } from './person-texts.js';
import { openFlags, pathAncestors, sameIdentity, verifyComponent, verifyRegular } from './platform.js';
import type { LockRelease } from './python-lock.js';
import { acquireWindowsNodeLock, type WindowsNodeLockOptions } from './windows-node-lock.js';

// Darwin's SDK value is used only on Darwin, and only after the runtime probe.
export const darwinLockFlags = () => openFlags(constants.O_RDWR | constants.O_CREAT |
  ((constants as unknown as Record<string, number>).O_EXLOCK ?? 0x20), 'darwin', constants, true);
export const lockContention = (error: unknown) => ['EAGAIN', 'EWOULDBLOCK'].includes((error as NodeJS.ErrnoException)?.code ?? '');

/** A private, disposable file proves that this runtime forwards the exclusive-open flag.
 * It does not certify distributed locking between different storage clients.
 */
export async function probeNodeLock(flags = darwinLockFlags()): Promise<boolean> {
  if (process.platform !== 'darwin') return false;
  let directory: string | undefined;
  let held: Awaited<ReturnType<typeof open>> | undefined;
  try {
    directory = await realpath(await mkdtemp(join('/private/tmp', 'sek-node-lock-')));
    const stat = await lstat(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink() || stat.mode & 0o077 ||
        typeof process.getuid !== 'function' || stat.uid !== process.getuid()) return false;
    const pathname = join(directory, 'probe.lock');
    held = await open(pathname, flags, 0o600);
    await verifyRegular(pathname, held);
    return await new Promise<boolean>(resolve => {
      const source = `const fs = require('node:fs'); try { const fd = fs.openSync(process.argv[1], Number(process.argv[2]), 0o600); fs.closeSync(fd); process.exitCode = 1; } catch (error) { process.exitCode = error.code === 'EAGAIN' ? 0 : 2; }`;
      const child = spawn(process.execPath, ['-e', source, pathname, String(flags)],
        { cwd: directory!, stdio: 'ignore', env: { ...process.env, NODE_OPTIONS: '' } });
      const timer = setTimeout(() => child.kill('SIGKILL'), 1000);
      // Wait for confirmed completion before closing the holder or selecting another backend.
      let failed = false;
      child.once('error', () => { failed = true; });
      child.once('close', code => { clearTimeout(timer); resolve(!failed && code === 0); });
    });
  } catch { return false; }
  finally {
    await held?.close();
    if (directory) await rm(directory, { recursive: true, force: true });
  }
}

/** Share concurrent probes, but only retain a successful independent-process proof.
 * A startup timeout or other inconclusive result must not disable the route for the session.
 */
export function nodeLockCapability(probe = probeNodeLock) {
  let capability: Promise<boolean> | undefined;
  return () => capability ??= probe().catch(() => false).then(available => {
    if (!available) capability = undefined;
    return available;
  });
}
/** Called at startup; direct library users share the same check on first acquisition. */
export const initialiseNodeLock = nodeLockCapability();

type Options = WindowsNodeLockOptions;
/** Darwin retains its capability gate; Windows checks the real held file on every acquisition. */
export async function acquireNodeLock(pathname: string, deadline: number, options: Options = {}): Promise<LockRelease> {
  if ((options.platform ?? process.platform) === 'win32') return acquireWindowsNodeLock(pathname, deadline, options);
  const now = options.now ?? Date.now, opener = options.opener ?? open;
  const pause = options.pause ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
  let expired = false, handedOver = false;
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  const acquire = async () => {
    try {
      const guards = await Promise.all(pathAncestors(dirname(pathname)).map(async name => ({ name, stat: await verifyComponent(name) })));
      const binding = async () => {
        for (const guard of guards) {
          const current = await verifyComponent(guard.name);
          if (!current.isDirectory() || !sameIdentity(current, guard.stat)) throw new Error('Lock directory identity changed.');
        }
      };
      while (!expired && now() < deadline) {
        try { handle = await opener(pathname, darwinLockFlags(), 0o600); break; }
        catch (error) {
          if (!lockContention(error)) throw error;
          await pause(Math.min(20, Math.max(0, deadline - now())));
        }
      }
      if (!handle || expired || now() >= deadline) throw new OwnWorkError('WRITER_BUSY');
      const identity = await verifyRegular(pathname, handle);
      await binding();
      if (expired || now() >= deadline) throw new OwnWorkError('WRITER_BUSY');
      let held = true, closing: Promise<void> | undefined;
      const owned = handle;
      const release = (() => {
        held = false;
        return closing ??= Promise.resolve().then(() => owned.close()).catch(() => { throw new OwnWorkError('WRITER_UNAVAILABLE', 'unknown'); });
      }) as LockRelease;
      release.verify = async () => {
        try {
          if (!held) throw new Error('Lock released.');
          if (!sameIdentity(identity, await verifyRegular(pathname, owned))) throw new Error('Lock identity changed.');
          await binding();
          if (!held) throw new Error('Lock released.');
        } catch (error) {
          if ((error as { code?: string }).code === 'DRIVE_UNSUPPORTED') throw Object.assign(error as Error, { effect: 'unknown' });
          throw new OwnWorkError('WRITER_UNAVAILABLE', 'unknown');
        }
      };
      handedOver = true;
      return release;
    } catch (error) {
      if ((error as { code?: string }).code === 'DRIVE_UNSUPPORTED') throw new DeliveryError('DRIVE_UNSUPPORTED', driveUnsupported.sv);
      throw error;
    } finally { if (!handedOver) await handle?.close(); }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([acquire(), new Promise<never>((_, reject) => {
      timer = setTimeout(() => { expired = true; reject(new OwnWorkError('WRITER_BUSY')); }, Math.max(0, deadline - now()));
    })]);
  } finally { if (timer) clearTimeout(timer); }
}
