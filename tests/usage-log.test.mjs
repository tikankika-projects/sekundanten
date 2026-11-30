import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, readFile, readdir, writeFile, symlink, lstat, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { UsageStore, UsageSession, usageRowSchema, usageLimits } from '../dist/usage-log.js';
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

test('usage entries have exactly their fixed fields and rounded writing times', async t => {
  const parent = await temporaryDirectory(t, 'sek-usage-fields-');
  const store = new UsageStore(parent, parent, async () => true, async () => {}, () => time);
  const session = new UsageSession(store, 'client', 'NOVA', fabricatedServiceVersion, () => time);
  await session.open();
  await session.call('own_work_create', 'ok', 'OK', 12, 42);
  await session.edit('added', 'own-work');
  await session.call('own_work_read', 'ok', 'OK', 3, 13);
  await session.close('closed');
  const values = await rows(parent);
  assert.deepEqual(values.map(row => row.kind), ['connection.open', 'call', 'edit', 'call', 'connection.close']);
  const base = ['at', 'kind', 'session', 'route', 'client', 'serviceVersion'];
  for (const row of values) {
    assert.equal(usageRowSchema.safeParse(row).success, true);
    const extra = row.kind === 'call' ? ['tool', 'outcome', 'code', 'durationMs', 'resultBytes'] : row.kind === 'edit' ? ['act', 'documentKind'] : row.kind === 'connection.close' ? ['end', 'calls'] : [];
    assert.deepEqual(Object.keys(row).sort(), [...base, ...extra].sort());
    assert.equal(row.client, 'nova'); assert.equal(row.route, 'client');
    assert.equal(usageRowSchema.safeParse({ ...row, path: 'Fabricated path' }).success, false);
  }
  assert.equal(values[1].at, '2026-11-20T12:34:00.000Z');
  assert.equal(values[2].at, values[1].at);
  assert.equal(values[3].at, '2026-11-20T12:34:56.789Z');
  assert.equal(values[4].calls, 2);
  assert.equal(new Set(values.map(row => row.session)).size, 1);
  assert.notEqual(session.id, new UsageSession(store, 'shell', 'Fabricated person', fabricatedServiceVersion).id);
});

test('disabled stores create nothing and queued writes recheck permission', async t => {
  const outer = await temporaryDirectory(t, 'sek-usage-disabled-'), parent = join(outer, 'logs');
  let allowed = false;
  const store = new UsageStore(parent, parent, async () => allowed);
  const session = new UsageSession(store, 'client', 'Fabricated account', fabricatedServiceVersion);
  assert.equal(await session.open(), 'unavailable');
  await assert.rejects(lstat(parent), { code: 'ENOENT' });
  allowed = true; const first = session.call('own_work_read', 'ok', 'OK', 1, 1); allowed = false;
  await first; await assert.rejects(lstat(parent), { code: 'ENOENT' });
});

test('expiry filters individual at values across process folders and keeps diagnostics unchanged', async t => {
  const parent = await temporaryDirectory(t, 'sek-usage-expiry-'), first = join(parent, randomUUID()), second = join(parent, randomUUID());
  await mkdir(first, { mode: 0o700 }); await mkdir(second, { mode: 0o700 });
  const store = new UsageStore(first, parent, async () => true, async () => {}, () => time);
  const session = new UsageSession(store, 'client', 'unknown', fabricatedServiceVersion, () => time);
  await session.open();
  const current = (await rows(parent))[0], old = { ...current, at: new Date(time - 31 * 86400_000).toISOString() };
  await writeFile(join(second, `usage-${randomUUID()}.jsonl`), JSON.stringify(old) + '\n' + JSON.stringify(current) + '\n', { mode: 0o600 });
  await writeFile(join(second, 'delivery.jsonl'), 'Fabricated diagnostics');
  // A restart forces expiry; ordinary appends now check expiry at most hourly.
  await store.maintain();
  await session.call('own_work_read', 'ok', 'OK', 1, 1);
  assert.equal((await rows(parent)).length, 3);
  assert.ok((await rows(parent)).every(row => row.at === current.at));
  await store.remove(); assert.deepEqual(await rows(parent), []);
  assert.equal(await readFile(join(second, 'delivery.jsonl'), 'utf8'), 'Fabricated diagnostics');
});

test('one store rotates full segments and retains every row', async t => {
  assert.deepEqual(usageLimits, { segmentBytes: 512 * 1024, parentBytes: 16 * 1024 * 1024, maxAgeDays: 30 });
  const parent = await temporaryDirectory(t, 'sek-usage-rotation-');
  const limits = { segmentBytes: 480, parentBytes: 10000, maxAgeDays: 30 };
  const store = new UsageStore(parent, parent, async () => true, async () => {}, () => time, limits);
  const expected = [];
  for (let i = 0; i < 8; i++) {
    const row = { at: new Date(time + i).toISOString(), kind: 'connection.open', session: randomUUID(), route: 'shell', client: 'unknown', serviceVersion: fabricatedServiceVersion };
    expected.push(row); assert.equal(await store.append(row), 'recorded');
  }
  const names = (await readdir(parent)).filter(name => name.startsWith('usage-'));
  assert.equal(names.length, 4, 'two rows fit in each segment, but three exceed the cap');
  for (const name of names) assert.ok((await lstat(join(parent, name))).size <= limits.segmentBytes);
  assert.deepEqual((await rows(parent)).sort((a, b) => a.at.localeCompare(b.at)), expected);
});

test('parent pruning retains exactly the newest segments by known modification times', async t => {
  const parent = await temporaryDirectory(t, 'sek-usage-pruning-');
  const expected = Array.from({ length: 9 }, () => ({ at: new Date(time).toISOString(), kind: 'connection.open',
    session: randomUUID(), route: 'shell', client: 'unknown', serviceVersion: fabricatedServiceVersion }));
  const bytes = Buffer.byteLength(JSON.stringify(expected[0]) + '\n');
  const limits = { segmentBytes: 480, parentBytes: 3 * bytes, maxAgeDays: 30 };
  // Creation and directory orders cannot stand in for oldest-first modification order.
  for (const i of [4, 0, 7, 2, 5, 1, 6, 3]) {
    const path = join(parent, `usage-${randomUUID()}.jsonl`);
    await writeFile(path, JSON.stringify(expected[i]) + '\n', { mode: 0o600 });
    await utimes(path, new Date(time + i * 1000), new Date(time + i * 1000));
  }
  const store = new UsageStore(parent, parent, async () => true, async () => {}, () => time, limits);
  assert.equal(await store.append(expected[8]), 'recorded');
  assert.deepEqual((await rows(parent)).map(row => row.session).sort(), expected.slice(6).map(row => row.session).sort());
});

test('unknown client claims and codes stay fixed and linked destinations are refused', async t => {
  const parent = await temporaryDirectory(t, 'sek-usage-safety-');
  const store = new UsageStore(parent, parent, async () => true);
  const session = new UsageSession(store, 'client', 'NOVA Fabricated account', fabricatedServiceVersion);
  await session.open();
  await session.call('Fabricated tool', 'ok', 'FabricatedCode', 1, 1);
  const values = await rows(parent);
  assert.equal(values[0].client, 'unknown');
  assert.equal(values[1].tool, 'unknown_tool'); assert.equal(values[1].code, 'INTERNAL_ERROR');
  const outside = await temporaryDirectory(t, 'sek-usage-outside-');
  await symlink(outside, join(parent, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  const unsafe = new UsageStore(join(parent, 'linked'), parent, async () => true);
  assert.equal(await new UsageSession(unsafe, 'shell', '', fabricatedServiceVersion).open(), 'unavailable');
  assert.deepEqual(await readdir(outside), []);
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

test('two stores in one process exclude each other with a bounded busy outcome', async t => {
  const parent = await temporaryDirectory(t, 'sek-usage-lock-');
  const first = new UsageStore(parent, parent, async () => true), second = new UsageStore(parent, parent, async () => true);
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  let inside = 0;
  const held = first.control(async () => { assert.equal(++inside, 1); entered.resolve(); await resume.promise; inside--; });
  await entered.promise;
  try {
    assert.equal(await second.control(async () => assert.fail('The contender must not enter')), undefined);
    assert.equal(inside, 1);
  } finally { resume.resolve(); await held; }
  await second.control(async () => { assert.equal(++inside, 1); inside--; });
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
  const source = `import { UsageStore } from ${JSON.stringify(new URL('../dist/usage-log.js', import.meta.url).href)};
    const store = new UsageStore(process.argv[1], process.argv[1], async () => true);
    process.on('message', async command => {
      if (command !== 'acquire') return;
      process.send('attempting');
      try { let entered = false; await store.control(async () => { entered = true; process.send('entered'); await new Promise(resolve => process.once('message', resolve)); }); process.send(entered ? 'released' : { code: 'USAGE_UNAVAILABLE' }); }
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
  assert.deepEqual(await second.next(), { code: 'USAGE_UNAVAILABLE' });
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
  const store = new UsageStore(parent, parent, async () => true, async () => {}, () => time, usageLimits,
    async path => {
      assert.equal(path, join(parent, '.usage.lock')); acquisitions++;
      if (!available) throw Object.assign(Error('Fabricated backend failure'), { code });
      return Object.assign(async () => {}, { verify: async () => {} });
    });
  assert.equal(await new UsageSession(store, 'client', 'NOVA', fabricatedServiceVersion, () => time).open(), 'unavailable');
  await store.control(async () => assert.fail('No control without the lock'));
  await store.reminderControl(async () => assert.fail('No reminder without the lock'));
  await store.maintain();
  await assert.rejects(store.remove(), { code: 'USAGE_UNAVAILABLE' });
  assert.equal(await readFile(file, 'utf8'), bytes);
  assert.equal(acquisitions, 5, 'each operation tries afresh');
  available = true;
  await store.remove(); assert.deepEqual(await rows(parent), []);
  assert.equal(acquisitions, 6);
});

for (const removal of [false, true]) for (const pauseAt of ['open', 'write']) for (const existing of [false, true]) test(`paused ${pauseAt} append ${existing ? 'extends' : 'creates'} a segment: ${removal ? 'refusal first' : 'append first'}`, { timeout: 10000 }, async t => {
  const fs = (await import('node:fs/promises')).default;
  const { syncBuiltinESMExports } = await import('node:module');
  const { BoxUsage } = await import('../dist/usage-box.js');
  const outer = await temporaryDirectory(t, 'sek-usage-mixed-backends-'), parent = join(outer, 'logs'), state = join(outer, 'state');
  await mkdir(parent, { mode: 0o700 }); await mkdir(state, { mode: 0o700 });
  const directory = join(parent, randomUUID()); await mkdir(directory, { mode: 0o700 });
  await writeFile(join(state, 'usage-log-provision.json'), JSON.stringify({ format: 1, onePerson: true, logParent: parent }), { mode: 0o600 });
  await writeFile(join(state, 'usage-log-choice.json'), JSON.stringify({ format: 1, parent, status: 'confirmed' }), { mode: 0o600 });
  const box = new BoxUsage(state, directory, async () => {}, () => time);
  const fresh = { at: new Date(time).toISOString(), kind: 'connection.open', session: randomUUID(), route: 'client', client: 'unknown', serviceVersion: fabricatedServiceVersion };
  const file = join(parent, `usage-${randomUUID()}.jsonl`);
  const bytes = JSON.stringify({ ...fresh, at: new Date(time - 31 * 86400_000).toISOString() }) + '\n' + JSON.stringify(fresh) + '\n';
  let held = false;
  const working = async () => {
    assert.equal(held, false); held = true;
    return Object.assign(async () => { held = false; }, { verify: async () => assert.equal(held, true) });
  };
  const writer = new UsageStore(directory, parent, () => box.permitted(), async () => {}, () => time, usageLimits, working);
  await writer.maintain(); // Make the append's own expiry unnecessary.
  await writeFile(file, bytes, { mode: 0o600 });
  const unavailable = new UsageStore(directory, parent, async () => false, async () => {}, () => time, usageLimits,
    async () => { assert.equal(held, true); throw Object.assign(Error('Fabricated unavailable backend'), { code: 'WRITER_UNAVAILABLE' }); });
  const earlier = { ...fresh, session: randomUUID() };
  if (existing) assert.equal(await writer.append(earlier), 'recorded');
  const entered = Promise.withResolvers(), resume = Promise.withResolvers(), original = fs.open;
  fs.open = async (path, ...args) => {
    const segment = String(path).startsWith(directory) && String(path).endsWith('.jsonl');
    if (segment && pauseAt === 'open') { entered.resolve(); await resume.promise; }
    const file = await original(path, ...args);
    if (segment && pauseAt === 'write') {
      const write = file.writeFile.bind(file);
      file.writeFile = async (...values) => { await write(...values); entered.resolve(); await resume.promise; };
    }
    return file;
  };
  syncBuiltinESMExports();
  const append = writer.append(fresh);
  try {
    await entered.promise; // The writer holds the lock across the explicit I/O barrier.
    if (removal) {
      const action = (await box.actions()).find(action => action.name === 'usage.stop');
      const reply = await box.choose(true, action.args, unavailable);
      assert.equal(reply.code, 'USAGE_REMOVAL_UNCONFIRMED');
      assert.equal(await box.status(), 'refused');
    } else await unavailable.maintain();
    assert.equal(held, true); assert.equal(await readFile(file, 'utf8'), bytes);
  } finally { resume.resolve(); fs.open = original; syncBuiltinESMExports(); }
  assert.equal(await append, removal ? 'unavailable' : 'recorded');
  assert.deepEqual(await rows(directory), [...(existing ? [earlier] : []), ...(removal ? [] : [fresh])]);
  const locked = new UsageStore(directory, parent, () => box.permitted(), async () => {}, () => time, usageLimits, working);
  if (removal) {
    assert.equal((await box.choose(true, {}, locked)).ok, true);
    assert.deepEqual(await rows(parent), []);
    assert.equal(await writer.append(fresh), 'unavailable');
  } else {
    await locked.maintain();
    assert.deepEqual((await rows(parent)).map(row => row.session).sort(), [fresh.session, fresh.session, ...(existing ? [earlier.session] : [])].sort());
    const action = (await box.actions()).find(action => action.name === 'usage.stop');
    assert.equal((await box.choose(true, action.args, locked)).ok, true);
    assert.deepEqual(await rows(parent), []);
  }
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
  await new UsageStore(parent, parent, async () => true, async () => {}, () => time).maintain();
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
  const store = new UsageStore(parent, parent, async () => true, async () => {}, () => time);
  try { await store.maintain(); }
  finally { fs.rmdir = original; syncBuiltinESMExports(); }
  assert.equal((await lstat(failed)).isDirectory(), true);
  await assert.rejects(lstat(healthy), { code: 'ENOENT' });
  await assert.rejects(lstat(expired), { code: 'ENOENT' });
  await store.maintain(); await assert.rejects(lstat(failed), { code: 'ENOENT' });
});

test('bad recognised segments are removed individually while healthy logging continues', async t => {
  const { link } = await import('node:fs/promises');
  const parent = await temporaryDirectory(t, 'sek-usage-bad-segments-');
  const target = join(parent, 'fabricated-target'); await writeFile(target, 'Fabricated untouched target', { mode: 0o600 });
  const bad = [];
  for (const [text, mode] of [['{broken\n', 0o600], ['x'.repeat(usageLimits.segmentBytes + 1), 0o600], ['unreadable', 0o644]]) {
    const path = join(parent, `usage-${randomUUID()}.jsonl`); bad.push(path); await writeFile(path, text, { mode });
  }
  const hardLink = join(parent, `usage-${randomUUID()}.jsonl`); bad.push(hardLink); await link(target, hardLink);
  const pending = join(parent, `.usage-pending-${randomUUID()}`); bad.push(pending); await writeFile(pending, 'Fabricated pending row', { mode: 0o600 });
  const store = new UsageStore(parent, parent, async () => true);
  assert.equal(await new UsageSession(store, 'client', 'NOVA', fabricatedServiceVersion).open(), 'recorded');
  for (const path of bad) await assert.rejects(lstat(path), { code: 'ENOENT' });
  assert.equal(await readFile(target, 'utf8'), 'Fabricated untouched target');
  assert.equal((await rows(parent)).length, 1);
});

test('a symbolic-link segment is removed without changing its target while healthy logging continues', async t => {
  const parent = await temporaryDirectory(t, 'sek-usage-linked-segment-');
  const target = join(parent, 'fabricated-target'); await writeFile(target, 'Fabricated untouched target', { mode: 0o600 });
  const linked = join(parent, `usage-${randomUUID()}.jsonl`);
  try { await symlink(target, linked); }
  catch (error) {
    if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
    t.skip('Windows symlink privilege is unavailable (EPERM); enable Developer Mode or the required privilege');
    return;
  }
  const store = new UsageStore(parent, parent, async () => true);
  assert.equal(await new UsageSession(store, 'client', 'NOVA', fabricatedServiceVersion).open(), 'recorded');
  await assert.rejects(lstat(linked), { code: 'ENOENT' });
  assert.equal(await readFile(target, 'utf8'), 'Fabricated untouched target');
  assert.equal((await rows(parent)).length, 1);
});

test('ordinary append reads no segment content and full expiry runs only when hourly maintenance is due', async t => {
  const parent = await temporaryDirectory(t, 'sek-usage-stat-only-'); let now = time;
  const store = new UsageStore(parent, parent, async () => true, async () => {}, () => now);
  const session = new UsageSession(store, 'client', 'NOVA', fabricatedServiceVersion, () => now);
  await session.open();
  const read = store.read.bind(store); let segmentReads = 0;
  store.read = async (path, maximum) => { if (/usage-.*\.jsonl$/.test(path)) segmentReads++; return read(path, maximum); };
  await session.call('own_work_read', 'ok', 'OK', 1, 1);
  assert.equal(segmentReads, 0);
  await assert.rejects(lstat(join(parent, '.usage-maintenance.json')), { code: 'ENOENT' });
  now += 3600_000;
  await session.call('own_work_read', 'ok', 'OK', 1, 1);
  assert.equal(segmentReads, 1);
  const marker = JSON.parse(await readFile(join(parent, '.usage-maintenance.json'), 'utf8'));
  assert.deepEqual(marker, { at: new Date(now).toISOString() });
  await session.call('own_work_read', 'ok', 'OK', 1, 1);
  assert.equal(segmentReads, 1);
  await writeFile(join(parent, '.usage-reminder.json'), JSON.stringify({ at: new Date(now - 8 * 86400_000).toISOString() }), { mode: 0o600 });
  assert.equal(await store.reminderDue(), true);
});

test('expiry-only startup creates nothing, preserves fresh rows, and refusal cleanup removes all usage', async t => {
  const { expireUsage } = await import('../dist/usage-log.js');
  const root = await temporaryDirectory(t, 'sek-usage-start-expiry-'), parent = join(root, 'logs');
  await expireUsage(parent, false, async () => {}, () => time);
  await assert.rejects(lstat(parent), { code: 'ENOENT' });
  await mkdir(parent, { mode: 0o700 });
  const file = join(parent, `usage-${randomUUID()}.jsonl`);
  const fresh = { at: new Date(time).toISOString(), kind: 'connection.open', session: randomUUID(), route: 'client', client: 'unknown', serviceVersion: fabricatedServiceVersion };
  await writeFile(file, JSON.stringify({ ...fresh, at: new Date(time - 31 * 86400_000).toISOString() }) + '\n' + JSON.stringify(fresh) + '\n', { mode: 0o600 });
  const empty = join(parent, `usage-${randomUUID()}.jsonl`); await writeFile(empty, '', { mode: 0o600 });
  await expireUsage(parent, false, async () => {}, () => time);
  assert.deepEqual(await rows(parent), [fresh]); await assert.rejects(lstat(empty), { code: 'ENOENT' });
  const pending = join(parent, `.usage-pending-${randomUUID()}`); await writeFile(pending, 'Fabricated pending row', { mode: 0o600 });
  await expireUsage(parent, true, async () => {}, () => time);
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
    const store = new UsageStore(parent, parent, async () => true, async () => {}, Date.now, usageLimits,
      (path, options) => acquireUsageLock(path, { ...options, ...linuxLockOptions }));
    await store.remove();
    await assert.rejects(lstat(path), { code: 'ENOENT' });
    assert.equal(await new UsageSession(store, 'client', 'NOVA', fabricatedServiceVersion).open(), 'recorded');
    await store.remove();
  } finally { configureWriterLock('auto'); }
  await assert.rejects(lstat(path), { code: 'ENOENT' });
});

for (const code of ['EIO', 'EMFILE', 'EAGAIN']) test(`a transient segment read failure preserves its bytes: ${code}`, async t => {
  const parent = await temporaryDirectory(t, 'sek-usage-transient-');
  const store = new UsageStore(parent, parent, async () => true);
  const session = new UsageSession(store, 'client', 'NOVA', fabricatedServiceVersion);
  assert.equal(await session.open(), 'recorded');
  const name = (await readdir(parent)).find(name => name.startsWith('usage-')), path = join(parent, name);
  const before = await readFile(path), read = store.read.bind(store);
  store.read = async (path, maximum) => { if (path.endsWith('.jsonl')) throw Object.assign(Error('Fabricated read failure'), { code }); return read(path, maximum); };
  await assert.rejects(store.maintain(), { code });
  assert.deepEqual(await readFile(path), before);
  store.read = read; await store.maintain();
  assert.deepEqual(await readFile(path), before);
});

test('maintenance writes bookkeeping only after seeing a usage segment', async t => {
  const parent = await temporaryDirectory(t, 'sek-usage-no-segments-');
  const diagnostics = join(parent, `delivery-${randomUUID()}.jsonl`);
  await writeFile(diagnostics, 'Fabricated diagnostics', { mode: 0o600 });
  const store = new UsageStore(parent, parent, async () => true);
  await store.maintain();
  await assert.rejects(lstat(join(parent, '.usage-maintenance.json')), { code: 'ENOENT' });
  const malformed = join(parent, `usage-${randomUUID()}.jsonl`); await writeFile(malformed, '{broken', { mode: 0o600 });
  await store.maintain(); await assert.rejects(lstat(malformed), { code: 'ENOENT' });
  assert.deepEqual(Object.keys(JSON.parse(await readFile(join(parent, '.usage-maintenance.json'), 'utf8'))), ['at']);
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
  await writeFile(preload, `import { BoxUsage } from ${JSON.stringify(new URL('../dist/usage-box.js', import.meta.url).href)};
    BoxUsage.prototype.status = async () => { throw Error('Fabricated unavailable choice status'); };`);
  const credential = await fixtureCredential(outer);
  const result = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, 'dist/index.js', '--bundle', f.path,
    '--mode', 'box', '--route', 'shell', '--client-label', 'fabricated-box', '--log-dir', join(parent, randomUUID())],
    { input: '', encoding: 'utf8', timeout: 10000, env: { ...process.env, ...credential, SEKUNDANTEN_STATE_DIR: state } });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
});
