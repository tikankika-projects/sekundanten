import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { createServer, type Server } from 'node:net';
import { dirname } from 'node:path';
import { acquireNodeLock, initialiseNodeLock } from './node-lock.js';
import { OwnWorkError } from './own-work-document.js';
import { pathAncestors, sameIdentity, verifyComponent, verifyRegular } from './platform.js';
import type { LockRelease } from './python-lock.js';

type Options = {
  budgetMs?: number;
  platform?: NodeJS.Platform;
  now?: () => number;
  capability?: () => Promise<boolean>;
  node?: Parameters<typeof acquireNodeLock>[2];
  linux?: { bind?: typeof bindAbstract };
};

/** An abstract address has no filesystem entry; the kernel drops it on process death.
 * All copies sharing a maintenance parent must share Linux's network namespace.
 */
async function bindAbstract(name: string): Promise<Server> {
  if (process.platform !== 'linux') throw new OwnWorkError('WRITER_UNAVAILABLE');
  const server = createServer(socket => { socket.destroy(); });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen({ path: name }, () => resolve(server));
  });
}

async function linuxLock(pathname: string, deadline: number, now: () => number, expired: () => boolean,
  opener: typeof open, bind = bindAbstract): Promise<LockRelease> {
  const guards = await Promise.all(pathAncestors(dirname(pathname)).map(async path => ({ path, stat: await verifyComponent(path) })));
  const parent = guards.at(-1)!.stat;
  if (!parent.isDirectory() || parent.uid !== BigInt(process.getuid!()) || parent.mode & 0o077n)
    throw new OwnWorkError('WRITER_UNAVAILABLE');
  // Paths and person identifiers never enter the socket namespace. A renamed
  // parent retains its address, while a replacement directory has a new one.
  const name = '\0sekundanten-usage-' + createHash('sha256').update(`${parent.dev}:${parent.ino}`).digest('hex');
  let server: Server | undefined, file: Awaited<ReturnType<typeof open>> | undefined;
  const binding = async () => {
    for (const guard of guards) {
      const current = await verifyComponent(guard.path);
      if (!current.isDirectory() || !sameIdentity(guard.stat, current)) throw new OwnWorkError('WRITER_UNAVAILABLE');
    }
  };
  const relinquish = async () => {
    // Closing the kernel resource must survive a changed root or a failed file
    // close. No directory entry is removed, including an earlier .held claim.
    try { await file?.close(); }
    finally {
      const held = server;
      if (held) await new Promise<void>((resolve, reject) => held.close(error => error ? reject(error) : resolve()));
    }
  };
  let handedOver = false;
  try {
    while (!expired() && now() < deadline) {
      await binding();
      try { server = await bind(name); break; }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
        await new Promise(resolve => setTimeout(resolve, Math.min(20, Math.max(0, deadline - now()))));
      }
    }
    if (!server || expired() || now() >= deadline) throw new OwnWorkError('WRITER_BUSY');
    await binding();
    file = await opener(pathname, constants.O_RDWR | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0), 0o600);
    const held = file, before = await verifyRegular(pathname, held);
    if (before.nlink !== 1n || before.uid !== BigInt(process.getuid!()) || before.mode & 0o077n) throw new OwnWorkError('WRITER_UNAVAILABLE');
    await binding();
    if (expired() || now() >= deadline) throw new OwnWorkError('WRITER_BUSY');
    let released = false, closing: Promise<void> | undefined;
    const release = (() => {
      released = true;
      return closing ??= (async () => {
        try { await binding(); }
        finally { await relinquish(); }
      })();
    }) as LockRelease;
    release.verify = async () => {
      if (released || !server?.listening) throw new OwnWorkError('WRITER_UNAVAILABLE');
      await binding();
      if (!sameIdentity(before, await verifyRegular(pathname, held))) throw new OwnWorkError('WRITER_UNAVAILABLE');
      if (released || !server?.listening) throw new OwnWorkError('WRITER_UNAVAILABLE');
    };
    handedOver = true;
    return release;
  } finally { if (!handedOver) await relinquish(); }
}

/** Usage logging never inherits the document writer's Python fallback policy. */
export async function acquireUsageLock(pathname: string, options: Options = {}): Promise<LockRelease> {
  const platform = options.platform ?? process.platform, now = options.now ?? Date.now;
  const deadline = now() + (options.budgetMs ?? 1000);
  if (platform === 'linux') {
    let expired = false, timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([linuxLock(pathname, deadline, now, () => expired, options.node?.opener ?? open, options.linux?.bind),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => { expired = true; reject(new OwnWorkError('WRITER_BUSY')); }, Math.max(0, deadline - now()));
        })]);
    } finally { clearTimeout(timer); }
  }
  if (platform !== 'darwin' && platform !== 'win32') throw new OwnWorkError('WRITER_UNAVAILABLE');
  if (platform === 'darwin') {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const capable = await Promise.race([(options.capability ?? initialiseNodeLock)(), new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new OwnWorkError('WRITER_BUSY')), Math.max(0, deadline - now()));
      })]);
      if (!capable) throw new OwnWorkError('WRITER_UNAVAILABLE');
    } finally { clearTimeout(timer); }
  }
  if (now() >= deadline) throw new OwnWorkError('WRITER_BUSY');
  return acquireNodeLock(pathname, deadline, { ...options.node, platform, now });
}
