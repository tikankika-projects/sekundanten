import { constants, type BigIntStats } from 'node:fs';
import { lstat, opendir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { acquireUsageLock } from './usage-lock.js';
import { publishGuardedFile } from './publication.js';
import { openRegular, verifyRegular, synchroniseDirectory, verifyComponent, sameIdentity, openFile, openFlags, pathHandleStat, removeTemporary } from './platform.js';
import { publicationTemporary } from './publication-temporary.js';
import type { FamilyUsageSession } from './usage-observer.js';

type StopSession = Pick<FamilyUsageSession, 'stopLog'>;
const requestBytes = Buffer.from('{"format":1,"action":"stop"}\n');
/** One bounded, content-free record; the native lock serialises stop, retry and resume. */
export class BoxUsageRecovery {
  private failedRequest = false;
  private readonly path: string;
  constructor(private readonly state: string, private readonly check: () => Promise<void>) {
    this.path = join(state, 'box-usage-removal.json');
  }
  /** Only the linked temporary of this exact private publication may be removed.
   * Called under the recovery lock; permission reads never repair state.
   */
  private async recoverPublication() {
    const parent = await verifyComponent(this.state);
    const identity = (path: string, temporary = false) => process.platform === 'win32'
      ? pathHandleStat(path, false, process.platform, lstat, undefined, temporary) : verifyComponent(path);
    const before = await identity(this.path);
    const valid = (stat: BigIntStats) => stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 2n &&
      stat.size === BigInt(requestBytes.length) && (process.platform === 'win32' ||
        stat.uid === BigInt(process.getuid!()) && (stat.mode & 0o7777n) === 0o600n);
    if (!valid(before)) throw Error('Invalid interrupted box removal publication');
    let count = 0;
    for await (const entry of await opendir(this.state)) {
      if (++count > 4096) throw Error('Unbounded box removal publication search');
      if (!entry.name.startsWith('.p-') || !publicationTemporary(entry.name, 'box-usage-removal.json')) continue;
      const path = join(this.state, entry.name), temporary = await identity(path, true);
      if (!valid(temporary) || !sameIdentity(before, temporary) || temporary.uid !== before.uid || temporary.mode !== before.mode) continue;
      const verify = async () => {
        await this.check();
        if (!sameIdentity(parent, await verifyComponent(this.state))) throw Error('Changed box removal state');
        for (const [name, isTemporary] of [[this.path, false], [path, true]] as const) {
          const current = await identity(name, isTemporary);
          if (!valid(current) || !sameIdentity(before, current) || current.uid !== before.uid || current.mode !== before.mode ||
              current.mtimeNs !== before.mtimeNs) throw Error('Changed box removal publication');
        }
      };
      for (const name of [this.path, path]) {
        await verify();
        const file = await openFile(name, openFlags(constants.O_RDONLY, process.platform, constants, true));
        try {
          const held = await file.stat({ bigint: true });
          if (!valid(held) || !sameIdentity(before, held)) throw Error('Changed box removal handle');
          const bytes = Buffer.alloc(requestBytes.length + 1);
          const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
          if (!bytes.subarray(0, bytesRead).equals(requestBytes)) throw Error('Invalid box removal publication content');
          await verify();
        } finally { await file.close(); }
      }
      await verify();
      await removeTemporary(path, before);
      await synchroniseDirectory(this.state);
      const remaining = await identity(this.path);
      if (remaining.nlink !== 1n || !sameIdentity(before, remaining)) throw Error('Unconfirmed box removal publication recovery');
      return;
    }
    throw Error('Unrecognised box removal hard link');
  }
  private async present(recover = false) {
    await this.check();
    const stat = await lstat(this.path).catch(error => { if (error.code === 'ENOENT') return undefined; throw error; });
    if (!stat) return false;
    if (recover && stat.nlink === 2) await this.recoverPublication();
    const file = await openRegular(this.path, false, true);
    try {
      const current = await verifyRegular(this.path, file);
      if (current.nlink !== 1n || current.size > 64n || process.platform !== 'win32' &&
          (current.uid !== BigInt(process.getuid!()) || current.mode & 0o077n) ||
          await file.readFile('utf8') !== '{"format":1,"action":"stop"}\n') throw Error('Invalid box removal record');
    } finally { await file.close(); }
    return true;
  }
  private async locked<T>(work: () => Promise<T>) {
    await this.check();
    const release = await acquireUsageLock(join(this.state, '.box-usage-removal-lock'), { budgetMs: 2000 });
    try { await release.verify(); await this.check(); return await work(); }
    finally { await release(); }
  }
  async permission(): Promise<'confirmed' | 'pending'> {
    try { return this.failedRequest || await this.present() ? 'pending' : 'confirmed'; }
    catch { return 'pending'; }
  }
  private async retry(session: StopSession) {
    const result = await session.stopLog('yes');
    // The family returns no persisted field for an already-off result. Confirm
    // its actual marker rather than treating an uncertain repeated no as success.
    let persisted = 'persisted' in result && result.persisted === true;
    if (!persisted && result.status === 'already') try {
      const file = await openRegular(join(this.state, 'usage-choice.json'), false, true);
      try {
        const stat = await verifyRegular(join(this.state, 'usage-choice.json'), file);
        persisted = stat.nlink === 1n && (process.platform === 'win32' || stat.uid === BigInt(process.getuid!()) && !(stat.mode & 0o077n));
      } finally { await file.close(); }
      if (persisted) await synchroniseDirectory(this.state);
    } catch { persisted = false; }
    if (persisted && result.removed === true) {
      await this.check(); await unlink(this.path); await synchroniseDirectory(this.state);
      this.failedRequest = false;
    }
    return { ...result, persisted };
  }
  async stop(session: StopSession) {
    this.failedRequest = true;
    let requested = false;
    try {
      return await this.locked(async () => {
        if (!await this.present(true)) await publishGuardedFile(this.path, requestBytes, { verify: this.check });
        requested = true;
        return { ...await this.retry(session), requested };
      });
    } catch {
      // Quiet this instance even when the durable recovery request could not be published.
      const result = await session.stopLog('yes');
      return { ...result, requested };
    }
  }
  async beforeCall(session: StopSession): Promise<boolean> {
    try {
      return await this.locked(async () => {
        if (await this.present(true)) await this.retry(session);
        return !this.failedRequest && !await this.present();
      });
    } catch { return false; }
  }
  async resume(session: FamilyUsageSession, ready = true) {
    return this.locked(async () => {
      if (await this.present(true)) await this.retry(session);
      if (this.failedRequest || await this.present()) return { status: 'stopped' as const, blocks: [] };
      // Controls bypass the observer. Load a peer's durable off choice before
      // asking the family to resume, including on a fresh connection.
      await session.admit(ready);
      return session.continueWithLog();
    });
  }
}
