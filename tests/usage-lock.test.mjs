import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { lstat, mkdir, open, readFile, readdir, rename, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { acquireUsageLock } from '../dist/usage-lock.js';
import { validateUsageLocation } from '../dist/usage-location.js';
import { temporaryDirectory, cleanupAfterTest } from './helpers.mjs';
import { testTime } from './time.mjs';
import { linuxLockOptions } from './usage-lock-fixture.mjs';

for (const platform of [undefined, 'linux']) test(`the ${platform ?? 'native'} usage backend uses only Node with Python poisoned and other child commands refused`,
  { skip: platform === 'linux' && process.platform === 'win32' }, async t => {
  const parent = await temporaryDirectory(t, 'sek-usage-node-only-');
  const source = `
    import assert from 'node:assert/strict';
    import childProcess from 'node:child_process';
    import { syncBuiltinESMExports } from 'node:module';
    const spawn = childProcess.spawn; let refused = 0;
    childProcess.spawn = function(command, ...args) {
      if (command !== process.execPath) { refused++; throw Error('A non-Node child was requested'); }
      return spawn(command, ...args);
    };
    for (const method of ['spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync'])
      childProcess[method] = () => { refused++; throw Error('A non-Node child was requested'); };
    syncBuiltinESMExports();
    const { UsageStore, UsageSession } = await import(${JSON.stringify(new URL('../dist/usage-log.js', import.meta.url).href)});
    const { acquireUsageLock } = await import(${JSON.stringify(new URL('../dist/usage-lock.js', import.meta.url).href)});
    const { linuxLockOptions } = await import(${JSON.stringify(new URL('./usage-lock-fixture.mjs', import.meta.url).href)});
    const platform = ${JSON.stringify(platform) ?? 'undefined'};
    let now = Date.now();
    const store = new UsageStore(process.argv[1], process.argv[1], async () => true, undefined, () => now, undefined,
      (path, options) => acquireUsageLock(path, { ...options, ...(platform ? linuxLockOptions : {}) }));
    const session = new UsageSession(store, 'client', 'NOVA', '0.0.0');
    assert.equal(await session.open(), 'recorded');
    let reminders = 0;
    for (let attempt = 0; attempt < 20 && !reminders; attempt++) {
      await store.reminderControl(async () => { assert.equal(await store.markReminder(), true); reminders++; });
      now += 61000;
      if (!reminders) await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(reminders, 1, 'the real lock must run the reminder callback');
    assert.equal((await store.export()).status, 'exported');
    await store.maintain(); await store.remove();
    assert.equal(refused, 0);
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', source, parent], {
    encoding: 'utf8', timeout: 15000,
    env: { ...process.env, SEKUNDANTEN_PYTHON: join(parent, 'nonexistent-python'), PATH: parent },
  });
  assert.equal(result.status, 0, result.stderr);
});

for (const capability of [async () => false, async () => { throw Error('Fabricated probe failure'); }])
  test('an unavailable macOS Node capability refuses usage without a Python fallback', async t => {
    const parent = await temporaryDirectory(t, 'sek-usage-probe-');
    await assert.rejects(acquireUsageLock(join(parent, '.usage.lock'), { platform: 'darwin', capability }));
    assert.deepEqual(await readdir(parent), []);
  });

test('a failed macOS Node open refuses usage without falling back to Python', { skip: process.platform !== 'darwin' }, async t => {
  const parent = await temporaryDirectory(t, 'sek-usage-open-');
  const failure = Object.assign(Error('Fabricated open refusal'), { code: 'EIO' });
  await assert.rejects(acquireUsageLock(join(parent, '.usage.lock'), { platform: 'darwin', capability: async () => true,
    node: { opener: async () => { throw failure; } } }), error => error === failure);
  assert.deepEqual(await readdir(parent), []);
});

test('the Linux socket lock excludes competitors, preserves the private persistent file and ignores old claims', { skip: process.platform === 'win32' }, async t => {
  const parent = await temporaryDirectory(t, 'sek-usage-socket-'), pathname = join(parent, '.usage.lock');
  const options = { ...linuxLockOptions, capability: async () => assert.fail('Linux must not probe a native lock') };
  const first = await acquireUsageLock(pathname, options);
  cleanupAfterTest(t, () => first(), 'close');
  await first.verify();
  const file = await lstat(pathname);
  assert.equal(file.isFile(), true);
  assert.equal(file.mode & 0o077, 0);
  await assert.rejects(lstat(pathname + '.held'), { code: 'ENOENT' });
  await assert.rejects(acquireUsageLock(pathname, { ...options, budgetMs: 80 }), { code: 'WRITER_BUSY' });
  assert.equal(await readFile(pathname, 'utf8'), '');
  await first(); await first();
  await assert.rejects(lstat(pathname + '.held'), { code: 'ENOENT' });
  await assert.rejects(first.verify(), { code: 'WRITER_UNAVAILABLE' });
  const second = await acquireUsageLock(pathname, options); await second();
  await assert.rejects(lstat(pathname + '.held'), { code: 'ENOENT' });
  // An earlier protocol's claim stays untouched and does not gate this lock.
  const { mkdir, utimes } = await import('node:fs/promises');
  await mkdir(pathname + '.held', { mode: 0o700 });
  const old = new Date(0); await utimes(pathname + '.held', old, old);
  const third = await acquireUsageLock(pathname, options); await third();
  assert.equal((await lstat(pathname + '.held')).isDirectory(), true);
});

test('a replaced Linux lock file is refused and never removed by its former owner', { skip: process.platform === 'win32' }, async t => {
  const parent = await temporaryDirectory(t, 'sek-usage-file-swap-'), pathname = join(parent, '.usage.lock');
  const held = await acquireUsageLock(pathname, linuxLockOptions);
  cleanupAfterTest(t, () => held(), 'close');
  await rename(pathname, pathname + '.old');
  await symlink(pathname + '.old', pathname);
  await assert.rejects(held.verify()); await held();
  assert.equal((await lstat(pathname)).isSymbolicLink(), true);
});

test('a Linux open that settles after its deadline never grants ownership and releases its socket', { skip: process.platform === 'win32', timeout: testTime(10000) }, async t => {
  const parent = await temporaryDirectory(t, 'sek-usage-late-open-'), path = join(parent, '.usage.lock');
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  cleanupAfterTest(t, async () => { resume.resolve(); const held = await acquireUsageLock(path, linuxLockOptions); await held(); }, 'close');
  const attempt = acquireUsageLock(path, { ...linuxLockOptions, budgetMs: testTime(1000),
    node: { opener: async (...args) => { const file = await open(...args); entered.resolve(); await resume.promise; return file; } } });
  const refused = assert.rejects(attempt, { code: 'WRITER_BUSY' });
  await Promise.race([entered.promise, attempt.then(() => assert.fail('The paused open cannot grant ownership'))]);
  await refused;
  await assert.rejects(acquireUsageLock(path, { ...linuxLockOptions, budgetMs: 30 }), { code: 'WRITER_BUSY' });
  resume.resolve();
  const next = await acquireUsageLock(path, linuxLockOptions); await next();
  await assert.rejects(lstat(path + '.held'), { code: 'ENOENT' });
});

test('Linux contention expires even when its injected wall clock does not advance', { skip: process.platform === 'win32', timeout: testTime(10000) }, async t => {
  const parent = await temporaryDirectory(t, 'sek-usage-frozen-clock-'), path = join(parent, '.usage.lock');
  const held = await acquireUsageLock(path, linuxLockOptions);
  cleanupAfterTest(t, () => held(), 'close');
  await assert.rejects(acquireUsageLock(path, { ...linuxLockOptions, now: () => 0, budgetMs: 30 }), { code: 'WRITER_BUSY' });
  await held.verify(); await held();
});

for (const path of ['\\\\server\\share\\logs', '\\\\?\\C:\\logs', '\\\\.\\C:\\logs', '//server/share/logs'])
  test(`Windows usage refuses a UNC or device path before resolving it: ${JSON.stringify(path)}`, async () => {
    await assert.rejects(validateUsageLocation(path, 'win32', async () => assert.fail('Do not resolve a refused path')));
  });

test('Windows usage refuses a mapped drive reported as UNC by Node, including an absent leaf', async () => {
  const seen = [];
  await assert.rejects(validateUsageLocation('Z:\\missing\\logs', 'win32', async path => {
    seen.push(path);
    if (path === 'Z:\\missing\\logs') throw Object.assign(Error('Fabricated absent folder'), { code: 'ENOENT' });
    return '\\\\server\\share\\missing';
  }), { code: 'UNC_UNSUPPORTED' });
  assert.deepEqual(seen, ['Z:\\missing\\logs', 'Z:\\missing']);
});

test('Windows usage accepts a local Node result without invoking an external drive query', async () => {
  await validateUsageLocation('C:\\Local\\logs', 'win32', async path => path);
});

test('the usage store refuses a Node-reported remote fallback before creating files', async t => {
  const parent = await temporaryDirectory(t, 'sek-usage-remote-store-');
  const source = `
    import assert from 'node:assert/strict';
    import fs from 'node:fs/promises';
    import { syncBuiltinESMExports } from 'node:module';
    const { UsageStore, UsageSession } = await import(${JSON.stringify(new URL('../dist/usage-log.js', import.meta.url).href)});
    const original = fs.realpath;
    fs.realpath = async path => path === process.argv[1] ? ${JSON.stringify('\\\\server\\share\\logs')} : original(path);
    syncBuiltinESMExports();
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const store = new UsageStore(process.argv[1], process.argv[1], async () => true);
    assert.equal(await new UsageSession(store, 'client', 'NOVA', '0.0.0').open(), 'unavailable');
    assert.equal((await store.export()).status, 'failed');
    assert.deepEqual(await fs.readdir(process.argv[1]), []);
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', source, parent], { encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, 0, result.stderr);
});
