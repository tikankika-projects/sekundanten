import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { chmod, link, lstat, mkdir, open, readFile, readdir, rename, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { acquireUsageLock } from '../dist/usage-lock.js';
import { temporaryDirectory, cleanupAfterTest } from './helpers.mjs';
import { linuxLockOptions } from './usage-lock-fixture.mjs';
import { testTime } from './time.mjs';

test('Linux ignores an earlier stranded claim without touching its contents or following a link', { skip: process.platform === 'win32' }, async t => {
  const parent = await temporaryDirectory(t, 'sek-usage-upgrade-'), pathname = join(parent, '.usage.lock');
  const claim = pathname + '.held', displaced = pathname + '.old';
  await mkdir(claim, { mode: 0o700 });
  await writeFile(join(claim, 'Fabricated.txt'), 'Fabricated bytes', { mode: 0o600 });
  const before = await lstat(claim, { bigint: true });
  const held = await acquireUsageLock(pathname, linuxLockOptions);
  cleanupAfterTest(t, () => held(), 'close');
  await held.verify(); await held();
  assert.equal((await lstat(claim, { bigint: true })).ino, before.ino);
  assert.equal(await readFile(join(claim, 'Fabricated.txt'), 'utf8'), 'Fabricated bytes');
  await rename(claim, displaced); await symlink(displaced, claim);
  const next = await acquireUsageLock(pathname, linuxLockOptions); await next();
  assert.equal((await lstat(claim)).isSymbolicLink(), true);
  assert.equal(await readFile(join(displaced, 'Fabricated.txt'), 'utf8'), 'Fabricated bytes');
});

test('a changed Linux parent refuses verification and release, then the restored parent can lock again', { skip: process.platform === 'win32' }, async t => {
  const outer = await temporaryDirectory(t, 'sek-usage-parent-'), parent = join(outer, 'logs'), old = join(outer, 'old');
  await mkdir(parent, { mode: 0o700 });
  const pathname = join(parent, '.usage.lock'), held = await acquireUsageLock(pathname, linuxLockOptions);
  cleanupAfterTest(t, () => held().catch(() => undefined), 'close');
  await rename(parent, old); await mkdir(parent, { mode: 0o700 });
  await assert.rejects(held.verify(), { code: 'WRITER_UNAVAILABLE' });
  await assert.rejects(held(), { code: 'WRITER_UNAVAILABLE' });
  assert.deepEqual(await readdir(parent), []);
  await rename(parent, join(outer, 'replacement')); await rename(old, parent);
  const next = await acquireUsageLock(pathname, linuxLockOptions); await next();
  assert.deepEqual(await readdir(parent), ['.usage.lock']);
});

test('a renamed Linux parent keeps its lock identity and a replacement parent has a distinct lock', { skip: process.platform === 'win32' }, async t => {
  const outer = await temporaryDirectory(t, 'sek-usage-lock-identity-'), parent = join(outer, 'logs'), moved = join(outer, 'moved');
  await mkdir(parent, { mode: 0o700 });
  const held = await acquireUsageLock(join(parent, '.usage.lock'), linuxLockOptions);
  cleanupAfterTest(t, () => held().catch(() => undefined), 'close');
  await rename(parent, moved); await mkdir(parent, { mode: 0o700 });
  await assert.rejects(acquireUsageLock(join(moved, '.usage.lock'), { ...linuxLockOptions, budgetMs: 40 }), { code: 'WRITER_BUSY' });
  const other = await acquireUsageLock(join(parent, '.usage.lock'), linuxLockOptions);
  cleanupAfterTest(t, () => other(), 'close');
  await assert.rejects(held(), { code: 'WRITER_UNAVAILABLE' });
  await other.verify(); await other();
  const next = await acquireUsageLock(join(moved, '.usage.lock'), linuxLockOptions); await next();
});

test('a failed Linux file close still relinquishes the socket', { skip: process.platform === 'win32' }, async t => {
  const parent = await temporaryDirectory(t, 'sek-usage-close-failure-'), pathname = join(parent, '.usage.lock');
  const held = await acquireUsageLock(pathname, { ...linuxLockOptions, node: { opener: async (...args) => {
    const file = await open(...args), close = file.close.bind(file);
    file.close = async () => { await close(); throw Object.assign(Error('Fabricated close failure'), { code: 'EIO' }); };
    return file;
  } } });
  cleanupAfterTest(t, () => held().catch(() => undefined), 'close');
  await assert.rejects(held(), { code: 'EIO' });
  const next = await acquireUsageLock(pathname, linuxLockOptions); await next();
});

test('a Linux bind that settles after the acquisition budget closes without granting ownership', { skip: process.platform === 'win32', timeout: testTime(10000) }, async t => {
  const parent = await temporaryDirectory(t, 'sek-usage-late-bind-'), pathname = join(parent, '.usage.lock');
  const entered = Promise.withResolvers(), resume = Promise.withResolvers(), closed = Promise.withResolvers();
  const server = { listening: true, close(callback) { this.listening = false; closed.resolve(); callback(); } };
  cleanupAfterTest(t, async () => { resume.resolve(); await closed.promise; }, 'close');
  const attempt = acquireUsageLock(pathname, { platform: 'linux', budgetMs: testTime(1000),
    linux: { bind: async () => { entered.resolve(); await resume.promise; return server; } } });
  const refused = assert.rejects(attempt, { code: 'WRITER_BUSY' });
  await Promise.race([entered.promise, attempt.then(() => assert.fail('The paused bind cannot grant ownership'))]);
  await refused;
  resume.resolve(); await closed.promise;
  assert.equal(server.listening, false);
  assert.deepEqual(await readdir(parent), [], 'a late bind never opens the lock file');
});

for (const code of ['EACCES', 'ENOSYS'])
test(`a refused Linux socket fails closed without creating a disk claim (${code})`, { skip: process.platform === 'win32' }, async t => {
  const parent = await temporaryDirectory(t, 'sek-usage-bind-refusal-');
  await assert.rejects(acquireUsageLock(join(parent, '.usage.lock'), { platform: 'linux',
    linux: { bind: async () => { throw Object.assign(Error('Fabricated bind refusal'), { code }); } } }), { code });
  assert.deepEqual(await readdir(parent), []);
});

for (const kind of ['link', 'hard-link', 'public-file', 'public-parent'])
test(`Linux refuses a ${kind} without retaining the socket`, { skip: process.platform === 'win32' }, async t => {
  const parent = await temporaryDirectory(t, 'sek-usage-private-lock-'), pathname = join(parent, '.usage.lock');
  const target = join(parent, 'Fabricated.txt'); await writeFile(target, 'Fabricated bytes', { mode: 0o600 });
  if (kind === 'link') await symlink(target, pathname);
  else if (kind === 'hard-link') await link(target, pathname);
  else if (kind === 'public-file') await writeFile(pathname, '', { mode: 0o644 });
  else await chmod(parent, 0o755);
  await assert.rejects(acquireUsageLock(pathname, linuxLockOptions));
  assert.equal(await readFile(target, 'utf8'), 'Fabricated bytes');
  // The failure must release the socket, so a safe retry can proceed.
  if (kind === 'public-parent') await chmod(parent, 0o700);
  else if (kind === 'public-file') await chmod(pathname, 0o600);
  else await rename(pathname, pathname + '.refused');
  const held = await acquireUsageLock(pathname, linuxLockOptions); await held();
});

test('native Linux releases a SIGKILLed holder for a fresh process to record, export, expire and remove usage',
  { skip: process.platform !== 'linux', timeout: testTime(20000) }, async t => {
  const parent = await temporaryDirectory(t, 'sek-usage-linux-kill-');
  const lockModule = new URL('../dist/usage-lock.js', import.meta.url).href;
  const usageModule = new URL('../dist/usage-log.js', import.meta.url).href;
  const holder = spawn(process.execPath, ['--input-type=module', '-e', `
    import { acquireUsageLock } from ${JSON.stringify(lockModule)};
    await acquireUsageLock(process.argv[1] + '/.usage.lock', { platform: 'linux' });
    process.send('held');
  `, parent], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  const exited = once(holder, 'exit');
  cleanupAfterTest(t, async () => { if (holder.exitCode === null && holder.signalCode === null) holder.kill('SIGKILL'); await exited; }, 'close');
  let errors = ''; holder.stderr.on('data', chunk => { errors += chunk; });
  await Promise.race([once(holder, 'message').then(([value]) => assert.equal(value, 'held')),
    exited.then(() => assert.fail('Holder exited before acquisition: ' + errors))]);
  const contender = spawn(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { acquireUsageLock } from ${JSON.stringify(lockModule)};
    await assert.rejects(acquireUsageLock(process.argv[1] + '/.usage.lock', { budgetMs: 100 }), { code: 'WRITER_BUSY' });
  `, parent], { stdio: ['ignore', 'pipe', 'pipe'] });
  const contended = once(contender, 'close');
  cleanupAfterTest(t, async () => { if (contender.exitCode === null && contender.signalCode === null) contender.kill('SIGKILL'); await contended; }, 'close');
  let contentionErrors = ''; contender.stderr.on('data', chunk => { contentionErrors += chunk; });
  assert.deepEqual(await contended, [0, null], contentionErrors);
  holder.kill('SIGKILL'); assert.equal((await exited)[1], 'SIGKILL');
  // Simulate the old version's abandoned directory as well as a killed new holder.
  await mkdir(join(parent, '.usage.lock.held'), { mode: 0o700 });
  const old = join(parent, `usage-${randomUUID()}.jsonl`);
  await writeFile(old, JSON.stringify({ at: new Date(Date.now() - 31 * 86400000).toISOString(), kind: 'connection.open',
    session: randomUUID(), route: 'client', client: 'unknown', serviceVersion: '0.0.0' }) + '\n', { mode: 0o600 });
  const fresh = spawn(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { readFile, readdir } from 'node:fs/promises';
    import { UsageStore, UsageSession } from ${JSON.stringify(usageModule)};
    const parent = process.argv[1];
    const store = new UsageStore(parent, parent, async () => true);
    await store.maintain();
    assert.equal((await readdir(parent)).filter(name => name.startsWith('usage-')).length, 0, 'expiry removed the old row');
    assert.equal(await new UsageSession(store, 'client', 'NOVA', '0.0.0').open(), 'recorded');
    assert.deepEqual(await store.export(), { status: 'exported', file: 'usage-export.jsonl', entries: 1 });
    assert.equal(JSON.parse((await readFile(parent + '/usage-export.jsonl', 'utf8')).trim()).kind, 'connection.open');
    await store.remove();
    assert.equal((await readdir(parent)).some(name => name.startsWith('usage-')), false, 'removal includes the export');
  `, parent], { stdio: ['ignore', 'pipe', 'pipe'] });
  const finished = once(fresh, 'close');
  cleanupAfterTest(t, async () => { if (fresh.exitCode === null && fresh.signalCode === null) fresh.kill('SIGKILL'); await finished; }, 'close');
  let output = '', failure = ''; fresh.stdout.on('data', chunk => { output += chunk; }); fresh.stderr.on('data', chunk => { failure += chunk; });
  assert.deepEqual(await finished, [0, null], failure);
  assert.equal(output, '', 'the lock emits no stdout');
});

test('native Linux discards socket peers but its visible name can be occupied between holders', { skip: process.platform !== 'linux', timeout: testTime(10000) }, async t => {
  // Observe the real abstract name without replacing the production binder.
  const parent = await temporaryDirectory(t, 'sek-usage-socket-peer-');
  const { createHash } = await import('node:crypto');
  const { createConnection } = await import('node:net');
  const stat = await lstat(parent, { bigint: true });
  const name = '\0sekundanten-usage-' + createHash('sha256').update(`${stat.dev}:${stat.ino}`).digest('hex');
  const held = await acquireUsageLock(join(parent, '.usage.lock'));
  let peer;
  cleanupAfterTest(t, async () => { peer?.destroy(); await held(); }, 'close');
  const row = (await readFile('/proc/net/unix', 'utf8')).split('\n').find(line => line.endsWith('@' + name.slice(1)));
  assert.ok(row, 'the active abstract name is visible in the kernel socket list');
  const observed = '\0' + row.slice(row.lastIndexOf(' @') + 2);
  assert.equal(observed, name);
  peer = createConnection({ path: observed });
  const closed = once(peer, 'close');
  const data = []; peer.on('data', chunk => data.push(chunk));
  await closed; assert.deepEqual(data, []);
  await held.verify(); await held();
  const competing = createServer();
  cleanupAfterTest(t, () => new Promise(resolve => competing.close(resolve)), 'close');
  await new Promise((resolve, reject) => { competing.once('error', reject); competing.listen({ path: observed }, resolve); });
  // This uses the same account; a second-account check needs a separate native
  // Linux environment. Observing the name requires no read of the private log.
  await assert.rejects(acquireUsageLock(join(parent, '.usage.lock'), { budgetMs: 100 }), { code: 'WRITER_BUSY' });
  await new Promise(resolve => competing.close(resolve));
  const next = await acquireUsageLock(join(parent, '.usage.lock'));
  cleanupAfterTest(t, () => next(), 'close');
  await next.verify(); await next();
});
