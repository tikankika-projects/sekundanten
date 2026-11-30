import { acquireNodeLock, initialiseNodeLock } from './node-lock.js';
import { OwnWorkError } from './own-work-document.js';

type Options = Parameters<typeof import('./python-lock.js').acquireLock>[2] & {
  budgetMs?: number;
  capability?: () => Promise<boolean>;
  node?: Parameters<typeof acquireNodeLock>[2];
};
let selection: 'auto' | 'node-only' = 'auto';
/** A launch-fixed policy matches the placement's declared runtimes. */
export function configureWriterLock(value: typeof selection) { selection = value; }
/** Windows has one Node backend; other platforms retain their existing selection policy. */
export async function acquireLock(helper: string, pathname: string, options: Options = {}) {
  const now = options.now ?? Date.now, deadline = now() + (options.budgetMs ?? 5000);
  if ((options.platform ?? process.platform) === 'win32')
    return acquireNodeLock(pathname, deadline, { ...options.node, platform: 'win32', now });
  if ((options.platform ?? process.platform) === 'darwin' && process.platform === 'darwin') {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const capable = await Promise.race([(options.capability ?? initialiseNodeLock)(), new Promise<false>(resolve => {
      timer = setTimeout(() => resolve(false), Math.max(0, deadline - Date.now()));
    })]).catch(() => false).finally(() => { if (timer) clearTimeout(timer); });
    if (capable) {
      try {
        const release = await acquireNodeLock(pathname, deadline);
        if (Date.now() >= deadline) { await release(); throw new OwnWorkError('WRITER_BUSY'); }
        return release;
      }
      catch (error) {
        // Contention, expiry and known identity refusal keep their own outcome. A completed
        // non-contention open failure may use the original helper with the remaining budget.
        if (error instanceof OwnWorkError || (error as { code?: string }).code === 'DRIVE_UNSUPPORTED') throw error;
      }
    }
  }
  if (selection === 'node-only') throw new OwnWorkError('WRITER_UNAVAILABLE');
  const { acquireLock: acquirePythonLock } = await import('./python-lock.js');
  return acquirePythonLock(helper, pathname, { ...options, deadline });
}

import { pathKey } from './platform.js';
import { setTimeout as setQueueTimer, clearTimeout as clearQueueTimer } from 'node:timers';
import type { LockRelease } from './python-lock.js';

type QueueTimer = ReturnType<typeof setQueueTimer> | number;
type QueuedOptions = Options & {
  acquire?: typeof acquireLock;
  setTimer?: (action: () => void, milliseconds: number) => QueueTimer;
  clearTimer?: (timer: QueueTimer) => void;
};
type QueuePlace = { deadline: number; now: () => number; start(): void; expire(): void };
const queuedLocks = new Map<string, QueuePlace[]>();

/** One process waits its turn before starting the unchanged backend's five-second acquisition window. */
export async function acquireQueuedLock(helper: string, pathname: string, options: QueuedOptions = {}): Promise<LockRelease> {
  const { acquire = acquireLock, setTimer = setQueueTimer, clearTimer = clearQueueTimer, ...backendOptions } = options;
  const now = options.now ?? (() => performance.now()), deadline = now() + 30_000;
  const key = pathKey(pathname, options.platform ?? process.platform);
  const queue = queuedLocks.get(key) ?? [];
  queuedLocks.set(key, queue);
  let timer: QueueTimer | undefined, started = false, finished = false;
  const clear = () => { if (timer !== undefined) { clearTimer(timer); timer = undefined; } };
  const removeEmpty = () => { if (!queue.length && queuedLocks.get(key) === queue) queuedLocks.delete(key); };
  let accept: () => void = () => {}, reject: (error: OwnWorkError) => void = () => {};
  const place: QueuePlace = { deadline, now,
    start() { started = true; clear(); accept(); },
    expire() {
      if (started || finished) return;
      finished = true; clear();
      const index = queue.indexOf(place);
      if (index !== -1) queue.splice(index, 1);
      removeEmpty(); reject(new OwnWorkError('WRITER_BUSY'));
    } };
  const finish = () => {
    if (finished) return;
    finished = true; clear(); queue.shift();
    while (queue.length) {
      const next = queue[0]!;
      if (next.now() >= next.deadline) { next.expire(); continue; }
      next.start(); break;
    }
    removeEmpty();
  };
  queue.push(place);
  if (queue.length === 1) started = true;
  else await new Promise<void>((resolve, refuse) => {
    accept = resolve; reject = refuse;
    timer = setTimer(() => place.expire(), Math.ceil(Math.max(0, deadline - now())));
  });
  try {
    const held = await acquire(helper, pathname, backendOptions);
    let releasing: Promise<void> | undefined;
    const release = (() => releasing ??= (async () => {
      try { await held(); } finally { finish(); }
    })()) as LockRelease;
    release.verify = () => held.verify();
    return release;
  } catch (error) { finish(); throw error; }
}
