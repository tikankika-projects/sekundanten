import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, readFile, readdir, writeFile, symlink, lstat, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { UsageStore, cleanUpLegacyUsage, usageLimits } from '../dist/usage-log.js';
import { temporaryDirectory } from './helpers.mjs';
import { linuxLockOptions } from './usage-lock-fixture.mjs';

const fabricatedServiceVersion = '0.0.0';

const time = Date.parse('2026-11-20T12:34:56.789Z');
async function rows(parent) {
  const result = [];
  async function scan(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isDirectory() && /^[a-f0-9-]{36}$/.test(entry.name)) await scan(join(dir, entry.name));
      if (entry.isFile() && entry.name.startsWith('usage-')) result.push(...(await readFile(join(dir, entry.name), 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse));
    }
  }
  await scan(parent); return result;
}

const freshRow = () => ({ at: new Date(time).toISOString(), kind: 'connection.open', session: randomUUID(), route: 'client', client: 'unknown', serviceVersion: fabricatedServiceVersion });

test('expiry filters individual at values across process folders and keeps diagnostics unchanged', async t => {
  const parent = await temporaryDirectory(t, 'sek-usage-expiry-'), first = join(parent, randomUUID()), second = join(parent, randomUUID());
  await mkdir(first, { mode: 0o700 }); await mkdir(second, { mode: 0o700 });
  const store = new UsageStore(first, parent, async () => {}, () => time);
  const current = freshRow(), old = { ...current, at: new Date(time - 31 * 86400_000).toISOString() };
  await writeFile(join(second, `usage-${randomUUID()}.jsonl`), JSON.stringify(old) + '\n' + JSON.stringify(current) + '\n', { mode: 0o600 });
  await writeFile(join(second, 'delivery.jsonl'), 'Fabricated diagnostics');
  // Each startup filters the existing rows without adding any.
  await store.maintain();
  assert.equal((await rows(parent)).length, 1);
  assert.ok((await rows(parent)).every(row => row.at === current.at));
  await store.remove(); assert.deepEqual(await rows(parent), []);
  assert.equal(await readFile(join(second, 'delivery.jsonl'), 'utf8'), 'Fabricated diagnostics');
});

test('the unchanged seven-day diagnostic prune leaves mixed process folders intact', async t => {
  const { pruneExpiredDiagnostics } = await import('../dist/diagnostics.js');
  const { utimes } = await import('node:fs/promises');
  const parent = await temporaryDirectory(t, 'sek-usage-mixed-'), directory = join(parent, randomUUID());
  await mkdir(directory, { mode: 0o700 });
  const delivery = join(directory, `delivery-${randomUUID()}.jsonl`), usage = join(directory, `usage-${randomUUID()}.jsonl`);
  await writeFile(delivery, 'Fabricated delivery diagnostics'); await writeFile(usage, 'Fabricated usage segment');
  const old = new Date(Date.now() - 8 * 86400_000);
  await utimes(delivery, old, old); await utimes(usage, old, old);
  await pruneExpiredDiagnostics(parent, join(parent, `delivery-${randomUUID()}.jsonl`), true);
  assert.equal(await readFile(delivery, 'utf8'), 'Fabricated delivery diagnostics');
  assert.equal(await readFile(usage, 'utf8'), 'Fabricated usage segment');
});

test('two legacy lock acquisitions in one process exclude each other with a bounded busy outcome', async t => {
  const parent = await temporaryDirectory(t, 'sek-usage-lock-');
  const { acquireUsageLock } = await import('../dist/usage-lock.js');
  const pathname = join(parent, '.usage.lock');
  const held = await acquireUsageLock(pathname);
  try { await assert.rejects(acquireUsageLock(pathname, { budgetMs: 80 }), { code: 'WRITER_BUSY' }); }
  finally { await held(); }
  const next = await acquireUsageLock(pathname); await next();
  assert.equal((await lstat(join(parent, '.usage.lock'))).isFile(), true);
  assert.equal(await readFile(join(parent, '.usage.lock'), 'utf8'), '');
});

async function backend(t, parent) {
  const { acquireUsageLock } = await import('../dist/usage-lock.js');
  try {
    const release = await acquireUsageLock(join(parent, '.usage.lock'), { budgetMs: 1000 });
    await release();
    t.diagnostic(`backend: Node (${process.platform === 'linux' ? 'abstract socket' : 'native'})`);
    return true;
  } catch (error) {
    if (error.code !== 'WRITER_UNAVAILABLE') throw error;
    t.skip('The Node usage backend is unavailable'); return false;
  }
}
async function lockChild(t, parent) {
  const { spawn } = await import('node:child_process');
  const source = `import { acquireUsageLock } from ${JSON.stringify(new URL('../dist/usage-lock.js', import.meta.url).href)};
    process.on('message', async command => {
      if (command !== 'acquire') return;
      process.send('attempting');
      try { const release = await acquireUsageLock(process.argv[1] + '/.usage.lock', { budgetMs: 1000 }); process.send('entered'); await new Promise(resolve => process.once('message', resolve)); await release(); process.send('released'); }
      catch (error) { process.send({ code: error.code }); }
    }); process.send('ready');`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', source, parent], { stdio: ['pipe', 'pipe', 'pipe', 'ipc'] });
  const messages = [], waits = [];
  child.on('message', message => { const waiter = waits.shift(); if (waiter) waiter(message); else messages.push(message); });
  const closed = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); await closed; });
  const next = () => messages.length ? Promise.resolve(messages.shift()) : new Promise(resolve => waits.push(resolve));
  assert.equal(await next(), 'ready');
  return { child, next, closed };
}

for (const kill of [false, true]) test(`real usage processes exclude each other and proceed after ${kill ? 'SIGKILL' : 'release'}`, { timeout: 20000 }, async t => {
  const parent = await temporaryDirectory(t, 'sek-usage-process-lock-');
  if (!await backend(t, parent)) return;
  const first = await lockChild(t, parent), second = await lockChild(t, parent);
  first.child.send('acquire'); assert.equal(await first.next(), 'attempting'); assert.equal(await first.next(), 'entered');
  second.child.send('acquire'); assert.equal(await second.next(), 'attempting');
  // Completion with BUSY proves the second participant actually tried while the first held the lock.
  assert.deepEqual(await second.next(), { code: 'WRITER_BUSY' });
  if (kill) { first.child.kill('SIGKILL'); assert.equal((await first.closed).signal, 'SIGKILL'); }
  else { first.child.send('release'); assert.equal(await first.next(), 'released'); }
  second.child.send('acquire'); assert.equal(await second.next(), 'attempting'); assert.equal(await second.next(), 'entered');
  second.child.send('release'); assert.equal(await second.next(), 'released');
});

for (const code of ['WRITER_BUSY', 'WRITER_UNAVAILABLE', 'DRIVE_UNSUPPORTED']) test(`usage backend failure never permits mutation and later acquisition retries: ${code}`, async t => {
  const parent = await temporaryDirectory(t, 'sek-usage-unavailable-');
  const file = join(parent, `usage-${randomUUID()}.jsonl`);
  const fresh = { at: new Date(time).toISOString(), kind: 'connection.open', session: randomUUID(), route: 'client', client: 'unknown', serviceVersion: fabricatedServiceVersion };
  const bytes = JSON.stringify({ ...fresh, at: new Date(time - 31 * 86400_000).toISOString() }) + '\n' + JSON.stringify(fresh) + '\n';
  await writeFile(file, bytes, { mode: 0o600 });
  let acquisitions = 0, available = false;
  const store = new UsageStore(parent, parent, async () => {}, () => time,
    async path => {
      assert.equal(path, join(parent, '.usage.lock')); acquisitions++;
      if (!available) throw Object.assign(Error('Fabricated backend failure'), { code });
      return Object.assign(async () => {}, { verify: async () => {} });
    });
  await store.maintain();
  await assert.rejects(store.remove(), { code: 'USAGE_UNAVAILABLE' });
  assert.equal(await readFile(file, 'utf8'), bytes);
  assert.equal(acquisitions, 2, 'each operation tries afresh');
  available = true;
  await store.remove(); assert.deepEqual(await rows(parent), []);
  assert.equal(acquisitions, 3);
});

test('maintenance removes only old recognised legacy mutex directories without following links', async t => {
  const parent = await temporaryDirectory(t, 'sek-usage-legacy-'), outside = await temporaryDirectory(t, 'sek-usage-legacy-target-');
  const old = new Date(time - 3600_001), recent = join(parent, `.usage-owner-${randomUUID()}`);
  const names = ['.usage-lock', `.usage-owner-${randomUUID()}`, `.usage-retired-${randomUUID()}`, '.usage-recover-1-2'];
  for (const name of names) {
    const path = join(parent, name); await mkdir(path, { mode: 0o700 });
    await writeFile(join(path, 'owner'), 'Fabricated legacy owner', { mode: 0o600 }); await utimes(path, old, old);
  }
  await mkdir(recent, { mode: 0o700 }); await utimes(recent, new Date(time), new Date(time));
  const unknown = join(parent, '.usage-owner-unknown'); await mkdir(unknown); await utimes(unknown, old, old);
  const linked = join(parent, `.usage-owner-${randomUUID()}`); await symlink(outside, linked, process.platform === 'win32' ? 'junction' : 'dir');
  await new UsageStore(parent, parent, async () => {}, () => time).maintain();
  for (const name of names) await assert.rejects(lstat(join(parent, name)), { code: 'ENOENT' });
  assert.equal((await lstat(recent)).isDirectory(), true); assert.equal((await lstat(unknown)).isDirectory(), true);
  assert.equal((await lstat(linked)).isSymbolicLink(), true); assert.deepEqual(await readdir(outside), []);
});

test('a failed legacy entry is skipped without stopping other clean-up or expiry and is retried', async t => {
  const fs = (await import('node:fs/promises')).default;
  const { syncBuiltinESMExports } = await import('node:module');
  const parent = await temporaryDirectory(t, 'sek-usage-legacy-failure-');
  const failed = join(parent, '.usage-lock'), healthy = join(parent, `.usage-retired-${randomUUID()}`);
  for (const path of [failed, healthy]) {
    await mkdir(path, { mode: 0o700 });
    const old = new Date(time - 3600_001); await utimes(path, old, old);
  }
  const expired = join(parent, `usage-${randomUUID()}.jsonl`);
  await writeFile(expired, JSON.stringify({ at: new Date(time - 31 * 86400_000).toISOString(), kind: 'connection.open',
    session: randomUUID(), route: 'client', client: 'unknown', serviceVersion: fabricatedServiceVersion }) + '\n', { mode: 0o600 });
  const original = fs.rmdir;
  fs.rmdir = async (path, ...args) => {
    if (path === failed) throw Object.assign(Error('Fabricated legacy race'), { code: 'ENOTEMPTY' });
    return original(path, ...args);
  };
  syncBuiltinESMExports();
  const store = new UsageStore(parent, parent, async () => {}, () => time);
  try { await store.maintain(); }
  finally { fs.rmdir = original; syncBuiltinESMExports(); }
  assert.equal((await lstat(failed)).isDirectory(), true);
  await assert.rejects(lstat(healthy), { code: 'ENOENT' });
  await assert.rejects(lstat(expired), { code: 'ENOENT' });
  await store.maintain(); await assert.rejects(lstat(failed), { code: 'ENOENT' });
});

test('bad recognised segments are removed individually while healthy retained rows stay', async t => {
  const { link } = await import('node:fs/promises');
  const parent = await temporaryDirectory(t, 'sek-usage-bad-segments-');
  const target = join(parent, 'fabricated-target'); await writeFile(target, 'Fabricated untouched target', { mode: 0o600 });
  const bad = [];
  for (const [text, mode] of [['{broken\n', 0o600], ['x'.repeat(usageLimits.segmentBytes + 1), 0o600], ['unreadable', 0o644]]) {
    const path = join(parent, `usage-${randomUUID()}.jsonl`); bad.push(path); await writeFile(path, text, { mode });
  }
  const hardLink = join(parent, `usage-${randomUUID()}.jsonl`); bad.push(hardLink); await link(target, hardLink);
  const pending = join(parent, `.usage-pending-${randomUUID()}`); bad.push(pending); await writeFile(pending, 'Fabricated pending row', { mode: 0o600 });
  const store = new UsageStore(parent, parent, async () => {}, () => time);
  const healthy = join(parent, `usage-${randomUUID()}.jsonl`);
  await writeFile(healthy, JSON.stringify(freshRow()) + '\n', { mode: 0o600 });
  await store.maintain();
  for (const path of bad) await assert.rejects(lstat(path), { code: 'ENOENT' });
  assert.equal(await readFile(target, 'utf8'), 'Fabricated untouched target');
  assert.equal((await rows(parent)).length, 1);
});

test('a symbolic-link segment is removed without changing its target while healthy retained rows stay', async t => {
  const parent = await temporaryDirectory(t, 'sek-usage-linked-segment-');
  const target = join(parent, 'fabricated-target'); await writeFile(target, 'Fabricated untouched target', { mode: 0o600 });
  const linked = join(parent, `usage-${randomUUID()}.jsonl`);
  try { await symlink(target, linked); }
  catch (error) {
    if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
    t.skip('Windows symlink privilege is unavailable (EPERM); enable Developer Mode or the required privilege');
    return;
  }
  const store = new UsageStore(parent, parent, async () => {}, () => time);
  const healthy = join(parent, `usage-${randomUUID()}.jsonl`);
  await writeFile(healthy, JSON.stringify(freshRow()) + '\n', { mode: 0o600 });
  await store.maintain();
  await assert.rejects(lstat(linked), { code: 'ENOENT' });
  assert.equal(await readFile(target, 'utf8'), 'Fabricated untouched target');
  assert.equal((await rows(parent)).length, 1);
});

test('expiry-only startup creates nothing, preserves fresh rows, and refusal cleanup removes all usage', async t => {
  const root = await temporaryDirectory(t, 'sek-usage-start-expiry-'), parent = join(root, 'logs');
  await cleanUpLegacyUsage({ parent, directory: parent }, async () => {}, () => time);
  await assert.rejects(lstat(parent), { code: 'ENOENT' });
  await mkdir(parent, { mode: 0o700 });
  const file = join(parent, `usage-${randomUUID()}.jsonl`);
  const fresh = { at: new Date(time).toISOString(), kind: 'connection.open', session: randomUUID(), route: 'client', client: 'unknown', serviceVersion: fabricatedServiceVersion };
  await writeFile(file, JSON.stringify({ ...fresh, at: new Date(time - 31 * 86400_000).toISOString() }) + '\n' + JSON.stringify(fresh) + '\n', { mode: 0o600 });
  const empty = join(parent, `usage-${randomUUID()}.jsonl`); await writeFile(empty, '', { mode: 0o600 });
  await cleanUpLegacyUsage({ parent, directory: parent }, async () => {}, () => time);
  assert.deepEqual(await rows(parent), [fresh]); await assert.rejects(lstat(empty), { code: 'ENOENT' });
  const pending = join(parent, `.usage-pending-${randomUUID()}`); await writeFile(pending, 'Fabricated pending row', { mode: 0o600 });
  await new UsageStore(parent, parent, async () => {}, () => time).remove();
  assert.deepEqual(await rows(parent), []); await assert.rejects(lstat(pending), { code: 'ENOENT' });
});

test('an ordinary real-server start expires existing usage rows without adding a row or reminder', async t => {
  const { spawnSync } = await import('node:child_process');
  const { fixture, cleanupAfterTest } = await import('./helpers.mjs');
  const { rm } = await import('node:fs/promises');
  const f = await fixture(); cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  const parent = await temporaryDirectory(t, 'sek-usage-ordinary-start-'), state = join(parent, 'state');
  const fresh = { at: new Date().toISOString(), kind: 'connection.open', session: randomUUID(), route: 'client', client: 'unknown', serviceVersion: fabricatedServiceVersion };
  await writeFile(join(parent, `usage-${randomUUID()}.jsonl`), JSON.stringify({ ...fresh, at: new Date(Date.now() - 31 * 86400_000).toISOString() }) + '\n' + JSON.stringify(fresh) + '\n', { mode: 0o600 });
  const result = spawnSync(process.execPath, ['dist/index.js', '--bundle', f.path, '--log-dir', parent],
    { input: '', encoding: 'utf8', timeout: 10000, env: { ...process.env, SEKUNDANTEN_STATE_DIR: state } });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(await rows(parent), [fresh]);
  await assert.rejects(lstat(join(parent, '.usage-reminder.json')), { code: 'ENOENT' });
});

test('Linux usage is Node-only independently of the document writer policy', { skip: process.platform === 'win32' }, async t => {
  const { configureWriterLock } = await import('../dist/writer-lock.js');
  const { acquireUsageLock } = await import('../dist/usage-lock.js');
  const parent = await temporaryDirectory(t, 'sek-usage-linux-node-only-');
  const path = join(parent, `usage-${randomUUID()}.jsonl`); await writeFile(path, 'Fabricated earlier usage', { mode: 0o600 });
  configureWriterLock('node-only');
  try {
    const store = new UsageStore(parent, parent, async () => {}, Date.now,
      (path, options) => acquireUsageLock(path, { ...options, ...linuxLockOptions }));
    await store.remove();
    await assert.rejects(lstat(path), { code: 'ENOENT' });
    await store.maintain();
  } finally { configureWriterLock('auto'); }
  await assert.rejects(lstat(path), { code: 'ENOENT' });
});

for (const code of ['EIO', 'EMFILE', 'EAGAIN']) test(`a transient segment read failure preserves its bytes: ${code}`, async t => {
  const parent = await temporaryDirectory(t, 'sek-usage-transient-');
  const store = new UsageStore(parent, parent);
  const path = join(parent, `usage-${randomUUID()}.jsonl`);
  await writeFile(path, JSON.stringify({ ...freshRow(), at: new Date().toISOString() }) + '\n', { mode: 0o600 });
  const before = await readFile(path), read = store.read.bind(store);
  store.read = async (path, maximum) => { if (path.endsWith('.jsonl')) throw Object.assign(Error('Fabricated read failure'), { code }); return read(path, maximum); };
  await assert.rejects(store.maintain(), { code });
  assert.deepEqual(await readFile(path), before);
  store.read = read; await store.maintain();
  assert.deepEqual(await readFile(path), before);
});

test('maintenance never writes bookkeeping even after seeing a malformed segment', async t => {
  const parent = await temporaryDirectory(t, 'sek-usage-no-segments-');
  const diagnostics = join(parent, `delivery-${randomUUID()}.jsonl`);
  await writeFile(diagnostics, 'Fabricated diagnostics', { mode: 0o600 });
  const store = new UsageStore(parent, parent);
  await store.maintain();
  const malformed = join(parent, `usage-${randomUUID()}.jsonl`); await writeFile(malformed, '{broken', { mode: 0o600 });
  await store.maintain(); await assert.rejects(lstat(malformed), { code: 'ENOENT' });
  await assert.rejects(lstat(join(parent, '.usage-maintenance.json')), { code: 'ENOENT' });
  assert.equal(await readFile(diagnostics, 'utf8'), 'Fabricated diagnostics');
});

test('the synthetic workspace harness never performs usage expiry', async t => {
  const { spawnSync } = await import('node:child_process');
  const { seedOwnWork } = await import('../tools/seed-own-work.mjs');
  const root = await temporaryDirectory(t, 'sek-native-usage-'), fixture = await seedOwnWork(root);
  const logs = await temporaryDirectory(t, 'sek-usage-synthetic-logs-');
  const path = join(logs, `usage-${randomUUID()}.jsonl`);
  const bytes = JSON.stringify({ at: new Date(Date.now() - 31 * 86400_000).toISOString(), kind: 'connection.open', session: randomUUID(), route: 'client', client: 'unknown', serviceVersion: fabricatedServiceVersion }) + '\n';
  await writeFile(path, bytes, { mode: 0o600 });
  const result = spawnSync(process.execPath, ['dist/index.js', '--workspace', fixture.root, '--log-dir', logs, '--developer-mode', 'true'],
    { input: '', encoding: 'utf8', timeout: 10000, env: { ...process.env, SEKUNDANTEN_STATE_DIR: join(root, 'state') } });
  assert.equal(result.status, 0, result.stderr); assert.equal(await readFile(path, 'utf8'), bytes);
  assert.deepEqual(await readdir(logs), [path.split(/[\\/]/).at(-1)]);
});

for (const ending of ['resume', 'EOF', ...(process.platform === 'win32' ? [] : ['SIGINT', 'SIGTERM', 'SIGHUP'])])
test(`the ordinary stdio transport handles ${ending} while startup usage expiry is paused`, { timeout: 15000 }, async t => {
  const { spawn } = await import('node:child_process');
  const { createInterface } = await import('node:readline');
  const { fixture, cleanupAfterTest } = await import('./helpers.mjs');
  const { rm } = await import('node:fs/promises');
  const f = await fixture(); cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  const parent = await temporaryDirectory(t, 'sek-usage-start-order-');
  const preload = join(parent, 'pause-expiry.mjs');
  await writeFile(preload, `import { UsageStore } from ${JSON.stringify(new URL('../dist/usage-log.js', import.meta.url).href)};
    const maintain = UsageStore.prototype.maintain;
    UsageStore.prototype.maintain = async function () { process.send('maintenance'); await new Promise(resolve => process.once('message', resolve)); return maintain.call(this); };`);
  const child = spawn(process.execPath, ['--import', pathToFileURL(preload).href, 'dist/index.js', '--bundle', f.path, '--log-dir', parent],
    { env: { ...process.env, SEKUNDANTEN_STATE_DIR: join(parent, 'state') }, stdio: ['pipe', 'pipe', 'pipe', 'ipc'] });
  const closed = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); await closed; });
  const entered = new Promise(resolve => child.once('message', resolve));
  const output = createInterface({ input: child.stdout });
  const reply = new Promise(resolve => output.on('line', line => { const value = JSON.parse(line); if (value.id === 1) resolve(value); }));
  assert.equal(await entered, 'maintenance');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'fabricated-startup', version: '1' } } }) + '\n');
  assert.equal((await reply).result.serverInfo.name, 'sekundanten');
  if (ending === 'resume') child.send('resume');
  if (ending.startsWith('SIG')) child.kill(ending);
  else child.stdin.end();
  let timer;
  try {
    const result = await Promise.race([closed, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('Shutdown waited for paused startup maintenance')), 4000);
    })]);
    assert.equal(result.code, { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 }[ending] ?? 0);
    assert.equal(result.signal, null);
  } finally { clearTimeout(timer); }
});

test('a box choice status error during startup maintenance leaves the connected service intact', async t => {
  const { spawnSync } = await import('node:child_process');
  const { fixture, cleanupAfterTest } = await import('./helpers.mjs');
  const { fixtureCredential } = await import('../tools/fixture-credential.mjs');
  const { rm } = await import('node:fs/promises');
  const f = await fixture(); cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  const outer = await temporaryDirectory(t, 'sek-usage-start-status-'), parent = join(outer, 'logs'), state = join(outer, 'state');
  await mkdir(parent, { mode: 0o700 }); await mkdir(state, { mode: 0o700 });
  await writeFile(join(state, 'usage-log-provision.json'), JSON.stringify({ format: 1, onePerson: true, logParent: parent }), { mode: 0o600 });
  const preload = join(outer, 'fail-status.mjs');
  await writeFile(preload, `import fs from 'node:fs/promises';
    import { syncBuiltinESMExports } from 'node:module';
    const open = fs.open;
    fs.open = async (path, ...args) => { if (String(path).endsWith('usage-log-choice.json')) throw Object.assign(Error('Fabricated unavailable choice'), { code: 'EIO' }); return open(path, ...args); };
    syncBuiltinESMExports();`);
  const credential = await fixtureCredential(outer);
  const result = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, 'dist/index.js', '--bundle', f.path,
    '--mode', 'box', '--route', 'shell', '--client-label', 'fabricated-box', '--log-dir', join(parent, randomUUID())],
    { input: '', encoding: 'utf8', timeout: 10000, env: { ...process.env, ...credential, SEKUNDANTEN_STATE_DIR: state } });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
});
