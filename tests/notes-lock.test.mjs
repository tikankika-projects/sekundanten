import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { acquireNotesLock } from '../dist/notes-lock.js';
import { acquireUsageLock } from '../dist/usage-lock.js';
import { temporaryDirectory, cleanupAfterTest } from './helpers.mjs';
import { testTime } from './time.mjs';

test('a killed notes writer releases its kernel lock with no Python or external helper', { timeout: testTime(30000) }, async t => {
  const root = await temporaryDirectory(t, 'sek-notes-lock-');
  const parent = join(root, 'notes'), usage = join(root, 'usage');
  await mkdir(parent, { mode: 0o700 }); await mkdir(usage, { mode: 0o700 });
  const child = fork(new URL('./notes-lock-fixture.mjs', import.meta.url), [parent], {
    env: { ...process.env, PATH: root, SEKUNDANTEN_PYTHON: join(root, 'no-python') }, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  const exited = once(child, 'exit');
  cleanupAfterTest(t, async () => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); await exited; }, 'close');
  const ready = await Promise.race([once(child, 'message'), exited.then(result => { throw Error('Lock child exited before holding: ' + result); })]);
  assert.equal(ready[0], 'held');
  await assert.rejects(acquireNotesLock(parent, 80), { code: 'WRITER_BUSY' });
  const separate = await acquireUsageLock(join(usage, '.usage.lock')); await separate();
  child.kill('SIGKILL'); await exited;
  const next = await acquireNotesLock(parent); await next.verify(); await next();
});
