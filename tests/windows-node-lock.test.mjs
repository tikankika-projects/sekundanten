import { testTime } from './time.mjs';
import assert from 'node:assert/strict';
import { constants } from 'node:fs';
import { open, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { acquireNodeLock } from '../dist/node-lock.js';
import { acquireLock, configureWriterLock } from '../dist/writer-lock.js';
import { OwnWorkStore } from '../dist/own-work-store.js';
import { createOwnWorkServer } from '../dist/own-work-server.js';
import { seedOwnWork } from '../tools/seed-own-work.mjs';
import { cleanupAfterTest, temporaryDirectory } from './helpers.mjs';

const pathname = '/fabricated/workspace.lock';
const io = code => Object.assign(new Error('Fabricated lock fault'), { code });
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
function model() {
  const state = { clock: 0, calls: [], closed: 0, secondClosed: 0, ino: 11n, held: true, componentIno: 1n, acquired: false };
  const stat = (ino = state.ino, dev = 1n) => ({ ino, dev, nlink: 1n, isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false });
  const handle = { stat: async options => { assert.equal(options.bigint, true); if (!state.held) throw io('EBADF'); return stat(11n, 9007199254740993n); }, close: async () => { state.closed++; } };
  const options = { platform: 'win32', now: () => state.clock, pause: async ms => { state.clock += ms; },
    inspect: async (_path, options) => { assert.equal(options.bigint, true); return stat(); },
    component: async () => ({ ...stat(state.componentIno), isFile: () => false, isDirectory: () => true }),
    opener: async (path, flags) => { state.calls.push({ path, flags }); if (state.acquired) assert.fail('No open of the lock name after handover'); if (state.calls.length === 1) return handle; throw io('EBUSY'); },
  };
  return { state, options, handle, stat };
}

test('Windows owns one persistent handle, ignores path dev representation, and verifies without reopening the lock', async () => {
  const f = model();
  const release = await acquireNodeLock(pathname, 5000, f.options);
  f.state.acquired = true;
  for (let index = 0; index < 3; index++) await release.verify();
  assert.equal(f.state.calls.length, 2);
  for (const call of f.state.calls) {
    assert.equal(call.path, pathname);
    assert.equal(call.flags, constants.O_RDWR | constants.O_CREAT | 0x10000000);
    assert.equal(call.flags & (constants.O_TRUNC | constants.O_EXCL), 0);
  }
  await release(); await release(); assert.equal(f.state.closed, 1);
  await assert.rejects(release.verify(), { code: 'WRITER_UNAVAILABLE', effect: 'unknown' });
});

for (const policy of ['auto', 'node-only']) test(`Windows ${policy} never probes or starts Python, including Node errors`, async () => {
  configureWriterLock(policy);
  try {
    const f = model();
    const options = { platform: 'win32', now: f.options.now, node: f.options,
      override: '', spawnProcess: () => assert.fail('Windows must not start Python'), capability: () => assert.fail('Windows must not probe a temp file') };
    const release = await acquireLock('unused.py', pathname, options); await release();
    f.state.calls = []; f.options.opener = async () => { throw io('EIO'); };
    await assert.rejects(acquireLock('unused.py', pathname, options), error => {
      assert.equal(error.code, 'WRITER_UNAVAILABLE'); assert.equal(error.effect, 'none');
      assert.equal(error.message, 'WRITER_UNAVAILABLE', 'A Node failure must not become PythonNotFoundError');
      return true;
    });
  } finally { configureWriterLock('auto'); }
});

for (const code of ['EBUSY', 'EPERM', 'EACCES', 'EIO', 'EINVAL', 'ENOSYS', 'ENOTSUP', 'EAGAIN', 'EWOULDBLOCK'])
  test(`Windows acquisition maps ${code} within its single budget`, async () => {
    const f = model(), delays = []; let attempts = 0;
    f.options.opener = async () => {
      if (++attempts > 20) throw io('EIO'); // A broken fake clock must fail assertions, never spin forever.
      throw io(code);
    };
    f.options.pause = async ms => {
      delays.push(ms);
      if (ms <= 0) throw io('EIO');
      f.state.clock += ms;
    };
    const budget = ['EPERM', 'EACCES'].includes(code) ? 5000 : 100;
    await assert.rejects(acquireNodeLock(pathname, budget, f.options), { code: code === 'EBUSY' ? 'WRITER_BUSY' : 'WRITER_UNAVAILABLE', effect: 'none' });
    assert.ok(f.state.clock <= budget);
    assert.ok(delays.every(ms => ms > 0), 'A retry must advance the fake clock');
    if (code === 'EBUSY') { assert.equal(f.state.clock, 100); assert.ok(attempts > 1); }
    else if (['EPERM', 'EACCES'].includes(code)) assert.ok(attempts > 1 && attempts <= 4);
    else assert.equal(attempts, 1);
  });

test('Windows rechecks the named identity after its self-check and closes a changed hold', async () => {
  const f = model(), opener = f.options.opener;
  f.options.opener = async (...args) => {
    if (f.state.calls.length === 1) f.state.ino++;
    return opener(...args);
  };
  await assert.rejects(acquireNodeLock(pathname, 5000, f.options), { code: 'WRITER_UNAVAILABLE', effect: 'none' });
  assert.equal(f.state.calls.length, 2); assert.equal(f.state.closed, 1);
});

for (const second of ['success', 'EPERM', 'EACCES', 'EIO', 'EAGAIN']) test(`Windows self-check refuses ${second} and closes every obtained handle`, async () => {
  const f = model(); let calls = 0;
  f.options.opener = async () => {
    if (++calls === 1) return f.handle;
    if (second !== 'success') throw io(second);
    return { close: async () => { f.state.secondClosed++; } };
  };
  await assert.rejects(acquireNodeLock(pathname, 5000, f.options), { code: 'WRITER_UNAVAILABLE', effect: 'none' });
  assert.equal(f.state.closed, 1); assert.equal(f.state.secondClosed, second === 'success' ? 1 : 0);
});

for (const fault of ['link', 'directory', 'two-links', 'zero-inode', 'unknown-inode']) test(`Windows pre-open lstat refuses ${fault} without following it`, async () => {
  const f = model();
  f.options.inspect = async () => ({ ...f.stat(), ...(fault === 'link' ? { isSymbolicLink: () => true } : fault === 'directory' ? { isFile: () => false } : fault === 'two-links' ? { nlink: 2n } : { ino: fault === 'zero-inode' ? 0n : undefined }) });
  let opened = 0;
  f.options.opener = async () => { opened++; assert.fail('Invalid named file must refuse before O_CREAT'); };
  await assert.rejects(acquireNodeLock(pathname, 5000, f.options), { code: fault === 'zero-inode' ? 'DRIVE_UNSUPPORTED' : 'WRITER_UNAVAILABLE' });
  assert.equal(opened, 0);
});

for (const loss of ['named-inode', 'ancestor', 'handle', 'zero-inode']) test(`Windows lost ${loss} refuses subsequent verification with unknown effect`, async () => {
  const f = model(), release = await acquireNodeLock(pathname, 5000, f.options);
  if (loss === 'named-inode') f.state.ino++;
  if (loss === 'ancestor') f.state.componentIno++;
  if (loss === 'handle') f.state.held = false;
  if (loss === 'zero-inode') f.state.ino = 0n;
  await assert.rejects(release.verify(), { code: loss === 'zero-inode' ? 'DRIVE_UNSUPPORTED' : 'WRITER_UNAVAILABLE', effect: 'unknown' });
  await release(); assert.equal(f.state.closed, 1);
});

for (const first of ['EBUSY', 'EPERM', 'EACCES']) test(`Windows deadline after contention and successful open retains ${first === 'EBUSY' ? 'busy' : first + ' unavailable'} and closes the handle`, async () => {
  const f = model(), failures = first === 'EBUSY' ? ['EBUSY'] : [first, 'EBUSY'];
  let opens = 0, owned = false, checked = false;
  f.options.opener = async () => {
    opens++;
    if (failures.length) throw io(failures.shift());
    if (!owned) { owned = true; f.state.clock = 4990; return f.handle; }
    checked = true; throw io('EBUSY');
  };
  const inspect = f.options.inspect;
  f.options.inspect = async (...args) => { if (checked) f.state.clock = 5001; return inspect(...args); };
  await assert.rejects(acquireNodeLock(pathname, 5000, f.options), {
    code: first === 'EBUSY' ? 'WRITER_BUSY' : 'WRITER_UNAVAILABLE', effect: 'none',
  });
  assert.equal(checked, true, 'All identity, self-check and binding checks must pass before expiry');
  assert.equal(f.state.clock, 5001); assert.equal(f.state.closed, 1); assert.equal(opens, first === 'EBUSY' ? 3 : 4);
});

test('Windows acquisition closes a late handle after its deadline refusal', { timeout: testTime(2000) }, async t => {
  const f = model(), started = Promise.withResolvers(), ready = Promise.withResolvers();
  let calls = 0;
  t.after(() => ready.resolve(f.handle));
  f.options.opener = async () => { if (++calls === 1) { started.resolve(); return await ready.promise; } throw io('EBUSY'); };
  const pending = acquireNodeLock(pathname, 30, f.options);
  const rejected = assert.rejects(pending, { code: 'WRITER_BUSY', effect: 'none' });
  await started.promise; await rejected; ready.resolve(f.handle);
  for (let count = 0; count < 100 && !f.state.closed; count++) await pause(5);
  assert.equal(f.state.closed, 1);
});

test('Windows closes both handles when the self-check completes after the deadline', { timeout: testTime(2000) }, async t => {
  const f = model(), started = Promise.withResolvers(), ready = Promise.withResolvers(); let calls = 0;
  const second = { close: async () => { f.state.secondClosed++; } };
  t.after(() => ready.resolve(second));
  f.options.opener = async () => { if (++calls === 1) return f.handle; started.resolve(); return await ready.promise; };
  const pending = acquireNodeLock(pathname, 30, f.options);
  const rejected = assert.rejects(pending, { code: 'WRITER_BUSY', effect: 'none' });
  await started.promise; await rejected;
  ready.resolve(second);
  for (let count = 0; count < 100 && !f.state.secondClosed; count++) await pause(5);
  assert.equal(f.state.closed, 1); assert.equal(f.state.secondClosed, 1);
});

for (const changed of ['replaced', 'missing']) test(`Windows refuses a ${changed} lock name between contention attempts before another open`, async () => {
  const f = model(); let opened = 0;
  f.options.opener = async () => { opened++; throw io('EBUSY'); };
  f.options.pause = async ms => { f.state.clock += ms; f.state.ino++; };
  const inspect = f.options.inspect;
  f.options.inspect = async (...args) => {
    if (changed === 'missing' && opened) throw io('ENOENT');
    return inspect(...args);
  };
  await assert.rejects(acquireNodeLock(pathname, 100, f.options), { code: 'WRITER_UNAVAILABLE', effect: 'none' });
  assert.equal(opened, 1, 'Do not follow a replacement or recreate a previously observed file');
});

test('Windows release failure is unavailable with unknown effect and remains idempotent', async () => {
  const f = model(); f.handle.close = async () => { f.state.closed++; throw io('EIO'); };
  const release = await acquireNodeLock(pathname, 5000, f.options);
  await assert.rejects(release(), { code: 'WRITER_UNAVAILABLE', effect: 'unknown' });
  await assert.rejects(release(), { code: 'WRITER_UNAVAILABLE', effect: 'unknown' });
  assert.equal(f.state.closed, 1);
});

for (const platform of ['win32', 'darwin']) test(`${platform} failed release after a confirmed publication replies unknown, never none`, { skip: platform === 'darwin' && process.platform !== 'darwin' }, async t => {
  const parent = await temporaryDirectory(t, 'sek-native-release-'), fixture = await seedOwnWork(parent);
  let confirmed = false, wrapped;
  const store = await OwnWorkStore.connect(fixture.root, phase => { if (phase === 'after_confirmed') confirmed = true; });
  const f = model();
  f.handle.close = async () => { f.state.closed++; if (confirmed) throw io('EIO'); };
  const opener = async (...args) => {
    wrapped = await open(...args); const close = wrapped.close.bind(wrapped);
    wrapped.close = async () => { await close(); if (confirmed) throw io('EIO'); };
    return wrapped;
  };
  t.mock.method(store, 'lock', async () => {
    const release = platform === 'win32' ? await acquireNodeLock(pathname, 5000, f.options)
      : await acquireNodeLock(join(fixture.root, '.journal/workspace.lock'), Date.now() + 1000, { opener });
    store.heldLock = release;
    return async () => { try { await release(); } finally { store.heldLock = undefined; } };
  });
  const server = createOwnWorkServer({ name: 'sekundanten', version: 'fixture', build: 'a'.repeat(64) }, store, 'learner');
  const client = new Client({ name: 'fabricated-release', version: '1' }), [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b); await client.connect(a); cleanupAfterTest(t, () => client.close(), 'close');
  const target = { serviceId: 'sekundanten', workspaceId: fixture.workspaceId, objectId: fixture.masterId };
  const before = await store.read(target, 'learner'), original = await readFile(join(fixture.root, 'own-work/master.md'));
  const reply = (await client.callTool({ name: 'own_work_commit', arguments: { target, operationId: randomUUID(), expectedRevision: before.revision,
    changes: { properties: { set: { title: 'Fabricated published change' } } } } })).structuredContent;
  assert.equal(confirmed, true, 'Reach the confirmed journal before injecting release failure');
  assert.equal(reply.ok, false); assert.equal(reply.code, 'WRITER_UNAVAILABLE'); assert.equal(reply.effect, 'unknown');
  assert.notDeepEqual(await readFile(join(fixture.root, 'own-work/master.md')), original);
});

for (const phase of ['after_prepared', 'after_published']) test(`Windows lost hold ${phase} never replies confirmed`, async t => {
  const parent = await temporaryDirectory(t, 'sek-native-lost-hold-'), fixture = await seedOwnWork(parent), f = model();
  const store = await OwnWorkStore.connect(fixture.root, at => { if (at === phase) f.state.held = false; });
  t.mock.method(store, 'lock', async () => {
    const release = await acquireNodeLock(pathname, 5000, f.options); store.heldLock = release;
    return async () => { try { await release(); } finally { store.heldLock = undefined; } };
  });
  const server = createOwnWorkServer({ name: 'sekundanten', version: 'fixture', build: 'a'.repeat(64) }, store, 'learner');
  const client = new Client({ name: 'fabricated-lost-hold', version: '1' }), [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b); await client.connect(a); cleanupAfterTest(t, () => client.close(), 'close');
  const target = { serviceId: 'sekundanten', workspaceId: fixture.workspaceId, objectId: fixture.masterId }, before = await store.read(target, 'learner');
  const reply = (await client.callTool({ name: 'own_work_commit', arguments: { target, operationId: randomUUID(), expectedRevision: before.revision,
    changes: { properties: { set: { title: 'Fabricated uncertain publication' } } } } })).structuredContent;
  assert.equal(reply.ok, false); assert.notEqual(reply.state, 'confirmed'); assert.equal(reply.effect, 'unknown');
});
