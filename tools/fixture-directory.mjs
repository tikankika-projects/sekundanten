import { lstat, mkdir, mkdtemp } from 'node:fs/promises';
import { rmSync, rmdirSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

// Filesystem simulations can temporarily replace process.platform in tests.
const hostPlatform = process.platform;
let ownedParent;

/** Windows TEMP usually lives in AppData; validate before creating any fixture. */
export async function fixtureTemporaryParent() {
  if (hostPlatform !== 'win32') return tmpdir();
  return ownedParent ??= windowsParent().catch(error => { ownedParent = undefined; throw error; });
}

async function windowsParent() {
  const { stateDirectory, validateStateDirectory } = await import('../dist/init-workspace.js');
  const supplied = process.env.SEK_TEST_FIXTURE_DIR;
  const parent = stateDirectory(supplied || resolve(homedir(), '.sek-test-fixtures'), hostPlatform);
  for (let ancestor = parent; ; ancestor = dirname(ancestor)) {
    try {
      const entry = await lstat(ancestor);
      if (!entry.isDirectory() || entry.isSymbolicLink()) throw new Error('Fixture ancestor must be an ordinary directory.');
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (dirname(ancestor) === ancestor) break;
  }
  await validateStateDirectory(parent, hostPlatform);
  // The file supervisor owns this directory and removes it even after a forced exit.
  const isolateUsage = async directory => {
    const local = join(directory, 'local-app-data');
    await mkdir(local, { recursive: true, mode: 0o700 });
    const stat = await lstat(local);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Fixture Local AppData must be an ordinary directory.');
    // The supervisor's children inherit this too. Packaging may read npm's real
    // cache, while every service still receives the isolated Local AppData.
    process.env.SEK_TEST_NPM_LOCALAPPDATA ??= process.env.LOCALAPPDATA ?? '';
    process.env.LOCALAPPDATA = local;
    return directory;
  };
  if (supplied) { await mkdir(parent, { recursive: true, mode: 0o700 }); return isolateUsage(parent); }
  let owned;
  for (let attempt = 0; attempt < 3; attempt++) {
    await mkdir(parent, { recursive: true, mode: 0o700 });
    try { owned = await mkdtemp(resolve(parent, 'run-')); break; }
    catch (error) { if (error.code !== 'ENOENT' || attempt === 2) throw error; }
  }
  process.once('exit', () => {
    try {
      rmSync(owned, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      // Another test process may still own a sibling; never remove those files.
      try { rmdirSync(parent); }
      catch (error) { if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error; }
    } catch (error) {
      process.stderr.write(`Test process fixture clean-up failed (${error.code ?? 'UNKNOWN'}).\n`);
      process.exitCode ||= 1;
    }
  });
  return isolateUsage(owned);
}
