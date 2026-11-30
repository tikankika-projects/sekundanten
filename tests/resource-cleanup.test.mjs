import { fixtureTemporaryParent } from '../tools/fixture-directory.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { pinSelectedSource } from '../dist/selected-source.js';
import { exclusiveFile, OwnWorkStore } from '../dist/own-work-store.js';
import { removeTemporary } from '../dist/platform.js';
import { publicationTemporary } from '../dist/publication-temporary.js';
import { readBounded, loadCatalogue } from '../dist/catalogue.js';
import { MaterialAdd } from '../dist/material-add.js';
import { Diagnostics } from '../dist/diagnostics.js';
import { WorkspaceInit } from '../dist/init-workspace.js';
import { WorkspaceRead, workspaceReadRef } from '../dist/workspace-read.js';
const fs = createRequire(import.meta.url)('node:fs/promises');
const failure = code => Object.assign(new Error('Fabricated failure'), { code });
async function fixture(t) {
  const root = await fs.realpath(await fs.mkdtemp(join(await fixtureTemporaryParent(), 'sek-fix3-')));
  t.after(() => fs.rm(root, { recursive: true, force: true })); return root;
}
async function patch(overrides, action) {
  const original = Object.fromEntries(Object.keys(overrides).map(key => [key, fs[key]]));
  Object.assign(fs, overrides); syncBuiltinESMExports();
  try { return await action(); } finally { Object.assign(fs, original); syncBuiltinESMExports(); }
}
async function onWindows(action) {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { ...descriptor, value: 'win32' });
  try { return await action(); } finally { Object.defineProperty(process, 'platform', descriptor); }
}
async function workspace(t) {
  const parent = await fixture(t), root = join(parent, 'study');
  const init = await WorkspaceInit.configure(process.cwd(), parent, 'fabricated', { stateDir: join(parent, 'state') });
  const asked = await init.run({ location: root });
  const made = await init.run({ location: root, confirm: asked.confirmation.token }); assert.equal(made.ok, true);
  const store = await OwnWorkStore.connectFolder(root, 'Eget material', made.workspace.ref);
  const options = { instance: 'fabricated', workspace: made.workspace.ref, under: workspaceReadRef('Eget material'), developer: true,
    store: async () => store, reads: new WorkspaceRead('fabricated', async () => ({ path: root, ref: made.workspace.ref })) };
  return { root, store, options };
}
test('POSIX selected source accepts a backslash before an apparent metadata name', { skip: process.platform === 'win32' }, async t => {
  const root = await fixture(t), path = join(root, 'Fabricated\\._notes.md'); await fs.writeFile(path, 'Fabricated bytes\n');
  assert.equal((await (await pinSelectedSource(path, 'Fabricated origin')).read()).body, 'Fabricated bytes\n');
});
test('POSIX exclusive creation accepts a backslash before an apparent metadata name', { skip: process.platform === 'win32' }, async t => {
  const root = await fixture(t), path = join(root, 'Fabricated\\Thumbs.db');
  await exclusiveFile(path, Buffer.from('Fabricated bytes\n')); assert.equal(await fs.readFile(path, 'utf8'), 'Fabricated bytes\n');
});
for (const prefix of ['.pending-', '.replacement-']) test(`Windows ${prefix} cleanup rechecks identity after EBUSY`, async t => {
  const root = await fixture(t), path = join(root, prefix + randomUUID()), displaced = join(root, 'Fabricated-original');
  await fs.writeFile(path, 'Fabricated original\n'); const identity = await fs.lstat(path, { bigint: true }), unlink = fs.unlink; let attempts = 0;
  await onWindows(() => patch({ unlink: async name => {
    if (name === path && ++attempts === 1) { await fs.rename(path, displaced); await fs.writeFile(path, 'Fabricated other file\n'); throw failure('EBUSY'); }
    return unlink(name);
  } }, () => removeTemporary(path, identity)));
  assert.equal(attempts, 1); assert.equal(await fs.readFile(path, 'utf8'), 'Fabricated other file\n');
});
test('Windows outer replacement retains its created identity through commit cleanup', async t => {
  const { store } = await workspace(t);
  const made = await store.create({ operationId: randomUUID(), title: 'Fabricated', text: 'Fabricated bytes\n' }, 'learner');
  const request = { target: made.target, operationId: randomUUID(), expectedRevision: made.revision,
    changes: { properties: { set: { title: 'Fabricated changed' } } } };
  const unlink = fs.unlink, link = fs.link; let outer, original, innerFailed = false, attempts = 0;
  store.lock = async () => async () => {};
  await onWindows(() => patch({ link: async (from, to) => {
    await link(from, to);
    if (basename(to).startsWith('.replacement-')) { outer = to; original = await fs.lstat(to, { bigint: true }); }
  }, unlink: async name => {
    if (outer && publicationTemporary(basename(name), basename(outer)) && !innerFailed) { innerFailed = true; throw failure('EIO'); }
    if (name === outer && ++attempts === 1) { await fs.rename(name, name + '-original'); await fs.writeFile(name, 'Fabricated other file\n'); throw failure('EBUSY'); }
    return unlink(name);
  } }, async () => { await assert.rejects(store.commit(request, 'learner')); }));
  assert.ok(original); assert.equal(innerFailed, true); assert.equal(attempts, 1); assert.equal(await fs.readFile(outer, 'utf8'), 'Fabricated other file\n');
});
for (const kind of ['read', 'validation']) test(`Windows bounded ${kind} failure survives a failed close`, async t => {
  const root = await fixture(t), path = join(root, 'Fabricated.txt'); await fs.writeFile(path, 'Fabricated bytes\n');
  const opener = fs.open, primary = failure('EIO');
  await onWindows(() => patch({ open: async (...args) => {
    const handle = await opener(...args), close = handle.close.bind(handle), stat = handle.stat.bind(handle); let exercised = false;
    if (kind === 'read') handle.read = async () => { exercised = true; throw primary; };
    else handle.stat = async options => { const result = await stat(options); if (!options?.bigint) { exercised = true; result.size = 2 * 1024 * 1024; } return result; };
    handle.close = async () => { await close(); if (exercised) throw failure('EPERM'); }; return handle;
  } }, async () => { await assert.rejects(readBounded(path), kind === 'read' ? error => error === primary : { code: 'INVALID_FILE' }); }));
});
test('Windows catalogue validation remains INVALID_FILE when close fails', async t => {
  const root = await fixture(t), path = join(root, 'Fabricated.json'); await fs.writeFile(path, '{}'); const opener = fs.open;
  await onWindows(() => patch({ open: async (...args) => {
    const handle = await opener(...args), close = handle.close.bind(handle), stat = handle.stat.bind(handle); let exercised = false;
    handle.stat = async options => { const result = await stat(options); if (!options?.bigint) { exercised = true; result.size = 2 * 1024 * 1024; } return result; };
    handle.close = async () => { await close(); if (exercised) throw failure('EPERM'); }; return handle;
  } }, () => assert.rejects(loadCatalogue(path), { code: 'INVALID_FILE' })));
});
test('Windows MaterialAdd record read preserves a read failure through close', async t => {
  const root = await fixture(t), path = join(root, randomUUID() + '.json'); await fs.writeFile(path, '{}');
  const add = new MaterialAdd({}), opener = fs.open, primary = failure('EIO');
  await onWindows(() => patch({ open: async (...args) => {
    const handle = await opener(...args), close = handle.close.bind(handle); let exercised = false;
    handle.readFile = async () => { exercised = true; throw primary; }; handle.close = async () => { await close(); if (exercised) throw failure('EPERM'); }; return handle;
  } }, () => assert.rejects(add.readRecord(path), error => error === primary)));
});
test('Windows MaterialAdd keeps its bounded UNKNOWN reply when release fails', async t => {
  const { store, options } = await workspace(t); await (await store.lock())(); store.lock = async () => async () => { throw failure('EPERM'); };
  const add = new MaterialAdd(options);
  // Simulate publication failing after recording evidence, independently of native Windows path adapters.
  add.writeRecord = async () => { throw Object.assign(failure('EIO'), { recorded: true }); };
  await onWindows(async () => { const reply = await add.add({ operationId: randomUUID(), under: options.under, name: 'Fabricated.txt',
    mediaType: 'text/plain', content: Buffer.from('Fabricated bytes\n').toString('base64') }); assert.equal(reply.code, 'UNKNOWN'); });
});
function event() { return { timestamp: new Date().toISOString(), requestId: randomUUID(), instanceId: randomUUID(), operation: 'support_discover',
  outcome: 'prepared', build: 'a'.repeat(64), releaseIdentity: 'b'.repeat(64), prepared: [] }; }
test('Windows Diagnostics ignores a crashed lock directory and survives failed lock-directory removal', async t => {
  const root = await fixture(t); await fs.mkdir(join(root, '.write-lock'));
  const log = new Diagnostics(root, 'win32'), rmdir = fs.rmdir;
  await patch({ rmdir: async (name, ...args) => { if (name === join(root, '.write-lock')) throw failure('EPERM'); return rmdir(name, ...args); } }, async () => {
    assert.equal(await log.append(event()), 'recorded'); assert.equal(await log.append(event()), 'recorded');
  });
  assert.equal((await fs.readFile(log.path, 'utf8')).trim().split('\n').length, 2);
});

test('selected-source metadata omission applies to the leaf rather than its parent folders', async t => {
  const root = await fixture(t), directory = join(root, '._Fabricated'); await fs.mkdir(directory);
  const path = join(directory, 'Fabricated.md'); await fs.writeFile(path, 'Fabricated bytes\n');
  assert.equal((await (await pinSelectedSource(path, 'Fabricated origin')).read()).body, 'Fabricated bytes\n');
});
test('Windows Diagnostics never removes a temporary it failed to create', async t => {
  const root = await fixture(t), opener = fs.open; let collided;
  await patch({ open: async (name, ...args) => {
    if (basename(name).startsWith('.pending-')) { collided = name; await fs.writeFile(name, 'Fabricated other file\n'); throw failure('EEXIST'); }
    return opener(name, ...args);
  } }, async () => { assert.equal(await new Diagnostics(root, 'win32').append(event()), 'unavailable'); });
  assert.ok(collided); assert.equal(await fs.readFile(collided, 'utf8'), 'Fabricated other file\n');
});
test('Windows Diagnostics rechecks its temporary identity on each cleanup retry', async t => {
  const root = await fixture(t), opener = fs.open, unlink = fs.unlink; let temporary, attempts = 0;
  await patch({ open: async (name, ...args) => {
    const handle = await opener(name, ...args);
    if (basename(name).startsWith('.pending-')) { temporary = name; handle.sync = async () => { throw failure('EIO'); }; }
    return handle;
  }, unlink: async name => {
    if (name === temporary && ++attempts === 1) { await fs.rename(name, name + '-original'); await fs.writeFile(name, 'Fabricated other file\n'); throw failure('EBUSY'); }
    return unlink(name);
  } }, async () => { assert.equal(await new Diagnostics(root, 'win32').append(event()), 'unavailable'); });
  assert.equal(attempts, 1); assert.equal(await fs.readFile(temporary, 'utf8'), 'Fabricated other file\n');
});
test('Windows Diagnostics per-process files retain competing appends', async t => {
  const root = await fixture(t), rows = [event(), event()];
  const logs = rows.map(() => new Diagnostics(root, 'win32'));
  assert.deepEqual(await Promise.all(logs.map((log, index) => log.append(rows[index]))), ['recorded', 'recorded']);
  const saved = (await Promise.all(logs.map(log => fs.readFile(log.path, 'utf8')))).flatMap(text => text.trim().split('\n').map(JSON.parse));
  assert.deepEqual(saved.map(row => row.requestId).sort(), rows.map(row => row.requestId).sort());
});
test('Windows Diagnostics appends without creating a lock file', async t => {
  const root = await fixture(t), log = new Diagnostics(root, 'win32');
  assert.equal(await log.append(event()), 'recorded');
  assert.equal(await log.append(event()), 'recorded');
  assert.equal((await fs.readFile(log.path, 'utf8')).trim().split('\n').length, 2);
  await assert.rejects(fs.lstat(join(root, '.write-lock-file')), { code: 'ENOENT' });
});
test('Windows MaterialAdd preserves an early bounded refusal through failed release', async t => {
  const { store, options } = await workspace(t); await (await store.lock())(); store.lock = async () => async () => { throw failure('EPERM'); };
  const add = new MaterialAdd(options); add.writeRecord = async () => {};
  await onWindows(async () => { const reply = await add.add({ operationId: randomUUID(), under: options.under, name: 'Fabricated.txt',
    mediaType: 'application/x-fabricated', content: Buffer.from('Fabricated bytes\n').toString('base64') }); assert.equal(reply.code, 'UNSUPPORTED_FORMAT'); });
});
