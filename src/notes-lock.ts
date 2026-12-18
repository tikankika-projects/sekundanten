import { join } from 'node:path';
import { lstat } from 'node:fs/promises';
import { OwnWorkError } from './own-work-document.js';
import { verifyComponent } from './platform.js';
import { acquireUsageLock } from './usage-lock.js';

/** An already guarded, private notes-only parent. Cooperating writers must
 * share a host and, on Linux, a network namespace. No Python fallback. */
export async function acquireNotesLock(parent: string, budgetMs = 1000) {
  const path = join(parent, '.notes.lock');
  const privateParent = async () => {
    const stat = await verifyComponent(parent);
    if (!stat.isDirectory() || process.platform !== 'win32' && (stat.uid !== BigInt(process.getuid!()) || stat.mode & 0o077n))
      throw new OwnWorkError('WRITER_UNAVAILABLE');
  };
  await privateParent();
  const release = await acquireUsageLock(path, { budgetMs });
  const verify = release.verify;
  release.verify = async () => {
    await privateParent(); await verify();
    const stat = await lstat(path, { bigint: true });
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n ||
      process.platform !== 'win32' && (stat.uid !== BigInt(process.getuid!()) || stat.mode & 0o077n))
      throw new OwnWorkError('WRITER_UNAVAILABLE');
  };
  try { await release.verify(); return release; }
  catch (error) { await release(); throw error; }
}
