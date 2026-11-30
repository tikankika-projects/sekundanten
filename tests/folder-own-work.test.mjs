import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { pathToFileURL } from 'node:url';
import { rows as readRows, cleanupAfterTest, checkoutDiagnostics } from './helpers.mjs';
import { destinationMatches } from './filesystem-destination.mjs';
import fs from 'node:fs';
import { fixtureTemporaryParent } from '../tools/fixture-directory.mjs';
import assert from 'node:assert/strict';
import { publicationTemporary } from '../dist/publication-temporary.js';
import { randomUUID } from 'node:crypto';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { registerOwnWorkTools } from '../dist/own-work-server.js';
import { WorkspaceInit } from '../dist/init-workspace.js';
import { canonical, OwnWorkStore } from '../dist/own-work-store.js';
import { installCallLogging } from '../dist/call-logging.js';
import { operationLookup } from '../dist/operation-lookup.js';
import { withPersonView } from '../dist/person-view.js';
import { operationLookupToolInput } from '../dist/shell-declarations.js';
import { workspaceReadRef } from '../dist/workspace-read.js';
import { snapshot, hash } from './helpers.mjs';

async function folder(t, own = 'Eget material') {
  const parent = await realpath(await mkdtemp(join(await fixtureTemporaryParent(), 'sek-folder-')));
  cleanupAfterTest(t, () => rm(parent, { recursive: true, force: true }));
  const root = join(parent, 'study');
  const init = await WorkspaceInit.configure(process.cwd(), parent, 'test', { stateDir: join(parent, 'state') });
  init.config.layout.folders = init.config.layout.folders.map(path => path === 'Eget material' ? own : path);
  init.config.layout.components = init.config.layout.components.map(component => component.kind === 'own' ? { ...component, folder: own } : component);
  const asked = await init.run({ location: root });
  const reply = await init.run({ location: root, confirm: asked.confirmation.token });
  assert.equal(reply.ok, true);
  return { root, ref: reply.workspace.ref, store: await OwnWorkStore.connectFolder(root, own, reply.workspace.ref) };
}
const createRequest = () => ({ operationId: randomUUID(), title: 'Fabricated note', text: 'Constructed text.\n' });
const recordPath = (root, operationId) => join(root, '_system/own-work/created', `${operationId}.json`);

async function captureCreation(store, request) {
  let prepared;
  store.fault = phase => { if (phase === 'after_create_prepared') prepared = JSON.parse(fs.readFileSync(recordPath(store.root, request.operationId), 'utf8')); };
  try {
    const saved = await store.create(request, 'learner');
    const required = Math.max(Buffer.byteLength(canonical(prepared)), (await readFile(recordPath(store.root, request.operationId))).length);
    return { saved, prepared, required };
  }
  finally { store.fault = undefined; }
}

test('prepared create retries a failed document sync before confirming and never duplicates the file', async t => {
  const { root, store } = await folder(t), request = createRequest();
  const documentPath = join(root, 'Eget material/Fabricated note.md');
  const promises = createRequire(import.meta.url)('node:fs/promises'), original = promises.open;
  // Start with a published file on every platform: Windows syncs its temporary before linking.
  store.fault = phase => { if (phase === 'after_create_published') throw Error('Injected interruption after publication'); };
  await assert.rejects(store.create(request, 'learner'), { code: 'IO_ERROR', effect: 'unknown' });
  store.fault = undefined;
  assert.ok((await readFile(documentPath)).length > 0);
  let failures = 2, synchronised = 0;
  promises.open = async (path, ...args) => {
    const handle = await original(path, ...args);
    if (await destinationMatches(path, documentPath, name => name === 'Fabricated note.md')) {
      const sync = handle.sync.bind(handle);
      handle.sync = async () => {
        if (failures > 0) { failures--; throw Object.assign(new Error('Injected document sync failure'), { code: 'EIO' }); }
        assert.equal(JSON.parse(await readFile(recordPath(root, request.operationId), 'utf8')).state, 'prepared');
        await sync(); synchronised++;
      };
    }
    return handle;
  };
  syncBuiltinESMExports();
  t.after(() => { promises.open = original; syncBuiltinESMExports(); });
  await assert.rejects(store.create(request, 'learner'), { code: 'IO_ERROR', effect: 'unknown' });
  assert.equal(JSON.parse(await readFile(recordPath(root, request.operationId), 'utf8')).state, 'prepared');
  await assert.rejects(store.create(request, 'learner'), { code: 'IO_ERROR', effect: 'unknown' });
  assert.equal(JSON.parse(await readFile(recordPath(root, request.operationId), 'utf8')).state, 'prepared');
  const saved = await store.create(request, 'learner');
  assert.equal(synchronised, 1);
  assert.equal(saved.state, 'confirmed');
  assert.equal(JSON.parse(await readFile(recordPath(root, request.operationId), 'utf8')).state, 'confirmed');
  assert.deepEqual(await store.create(request, 'learner'), saved);
  assert.deepEqual(await readdir(join(root, 'Eget material')), ['Fabricated note.md']);
});

for (const damage of ['deleted', 'corrupt']) {
  test(`historical folder commits distinguish ${damage} from proven deletion`, async t => {
    const { root, ref, store } = await folder(t);
    const saved = await store.create(createRequest(), 'learner');
    const request = { target: saved.target, operationId: randomUUID(), expectedRevision: saved.revision,
      changes: { properties: { set: { title: 'Changed title' } } } };
    const outcome = await store.commit(request, 'learner');
    const documentPath = join(root, 'Eget material', saved.name), bytes = await readFile(documentPath);
    const journal = join(root, '_system/own-work/journal', request.operationId + '.json');
    if (damage === 'deleted') await rm(documentPath); else await writeFile(documentPath, '---\nsek: [broken\n');
    const reconnected = await OwnWorkStore.connectFolder(root, 'Eget material', ref);
    const journalBefore = await readFile(journal);
    await assert.rejects(reconnected.inspect(saved.target, request.operationId, 'learner'), { code: damage === 'deleted' ? 'NOT_FOUND' : 'UNREADABLE_DOCUMENT' });
    assert.deepEqual(await readFile(journal), journalBefore, 'lookup stays pure');
    for (const current of [store, reconnected]) {
      for (const action of [() => current.recover(saved.target, request.operationId, 'learner'), () => current.commit(request, 'learner')])
        await assert.rejects(action(), { code: damage === 'deleted' ? 'NOT_FOUND' : 'UNREADABLE_DOCUMENT' });
      await assert.rejects(current.recover(saved.target, request.operationId, 'observer'), { code: 'NOT_FOUND' });
      await assert.rejects(current.inspect({ ...saved.target, workspaceId: randomUUID() }, request.operationId, 'learner'), { code: 'SCOPE_MISMATCH' });
    }
    if (damage === 'deleted') {
      assert.deepEqual(JSON.parse(await readFile(journal)), { format: 2, state: 'deleted', operationId: request.operationId });
      await assert.rejects(readFile(documentPath), { code: 'ENOENT' });
    } else {
      assert.deepEqual(await readFile(journal), journalBefore);
      await assert.rejects(reconnected.commit({ ...request, changes: { properties: { set: { title: 'Another request' } } } }, 'learner'), { code: 'OPERATION_CONFLICT' });
      for (const actor of ['observer', 'ai']) await assert.rejects(reconnected.inspect(saved.target, request.operationId, actor), { code: 'NOT_FOUND' });
      await assert.rejects(reconnected.inspect({ ...saved.target, objectId: randomUUID() }, request.operationId, 'learner'), { code: 'OPERATION_CONFLICT' });
      await writeFile(documentPath, bytes);
      assert.deepEqual(await reconnected.inspect(saved.target, request.operationId, 'learner'), outcome);
      await writeFile(join(root, 'Eget material/Copy.md'), bytes);
      for (const action of [() => reconnected.inspect(saved.target, request.operationId, 'learner'), () => reconnected.recover(saved.target, request.operationId, 'learner'), () => reconnected.commit(request, 'learner')]) await assert.rejects(action(), { code: 'DUPLICATE_IDENTITY' });
    }
  });
}

test('creation byte capacity admits an exact prepared record and refuses the next document', async t => {
  const { root, store } = await folder(t), request = createRequest();
  const limits = (await store.describe('learner')).limits;
  const { saved, required } = await captureCreation(store, request);
  const path = recordPath(root, request.operationId);
  await rm(path); await rm(join(root, 'Eget material', saved.name));
  await writeFile(join(root, '_system/own-work/created/capacity-padding'), Buffer.alloc(limits.creationJournalBytes - required));
  const exact = await store.create(request, 'learner');
  assert.equal(exact.state, 'confirmed'); assert.deepEqual(await store.create(request, 'learner'), exact);
  await assert.rejects(store.create({ ...request, operationId: randomUUID() }, 'learner'), { code: 'JOURNAL_CAPACITY', effect: 'none' });
  assert.ok((await readFile(path)).length < required, 'prepared bytes retain terminal capacity');
  assert.deepEqual(await readdir(join(root, 'Eget material')), [saved.name]);
  assert.equal(limits.creationJournalBytes, 32 * 1024 * 1024); assert.equal(limits.creationJournalRecords, 1000);
});

test('creation capacity reuses unchanged validation and detects a changed record', async t => {
  const { root, store } = await folder(t), request = createRequest();
  await store.create(request, 'learner');
  const path = recordPath(root, request.operationId);
  // Warm validation, then measure two saves while the journal still has room.
  await store.create({ ...request, operationId: randomUUID() }, 'learner');
  const promises = createRequire(import.meta.url)('node:fs/promises'), original = promises.open;
  let reads = 0;
  promises.open = async (name, ...args) => {
    const handle = await original(name, ...args);
    if (name === path) {
      const read = handle.read.bind(handle);
      handle.read = async (...args) => { reads++; return read(...args); };
    }
    return handle;
  };
  syncBuiltinESMExports();
  const started = performance.now();
  try {
    for (let index = 0; index < 2; index++) await store.create({ ...request, operationId: randomUUID() }, 'learner');
    assert.equal(reads, 0, 'unchanged records need no repeated content reads');
    const record = JSON.parse(await readFile(path));
    await writeFile(path, canonical({ ...record, revision: 'x'.repeat(64) }));
    await assert.rejects(store.create({ ...request, operationId: randomUUID() }, 'learner'), { code: 'UNREADABLE_OPERATION', effect: 'none' });
    assert.ok(reads > 0, 'a changed record must be read again');
  } finally { promises.open = original; syncBuiltinESMExports(); }
  t.diagnostic(`two warm saves and changed-record refusal: ${(performance.now() - started).toFixed(1)} ms`);
});

test('a published prepared creation keeps terminal capacity while another save fills the journal', async t => {
  const { root, store } = await folder(t), first = createRequest(), next = { ...createRequest(), title: 'Fabricated capacity neighbour' };
  store.fault = phase => { if (phase === 'after_create_published') throw Error('Fabricated interrupted confirmation'); };
  await assert.rejects(store.create(first, 'learner'), { effect: 'unknown' });
  store.fault = undefined;
  const preparedPath = recordPath(root, first.operationId), preparedBytes = await readFile(preparedPath);
  const { saved: probe, required } = await captureCreation(store, next);
  await rm(recordPath(root, next.operationId)); await rm(join(root, 'Eget material', probe.name));
  const directory = dirname(preparedPath), limit = (await store.describe('learner')).limits.creationJournalBytes;
  await writeFile(join(directory, 'capacity-padding'), Buffer.alloc(limit - preparedBytes.length - required));
  assert.equal((await store.create(next, 'learner')).state, 'confirmed');
  const used = async () => (await Promise.all((await readdir(directory)).map(name => fs.promises.stat(join(directory, name))))).reduce((sum, stat) => sum + stat.size, 0);
  const before = await used();
  assert.ok(before <= limit && limit - before < 1024, 'the unrelated save must fill the journal to its terminal reservation');
  assert.equal((await store.create(first, 'learner')).state, 'confirmed');
  assert.ok(await used() <= limit, 'confirming the earlier published save must not exceed journal capacity');
  assert.ok((await readFile(preparedPath)).length < preparedBytes.length, 'the prepared record retains its terminal reservation across interruption');
});

for (const damage of ['new-invalid-format', 'new-invalid-record', 'replaced-invalid-format', 'restored-mtime']) test(`warm creation validation refuses ${damage}`, async t => {
  const { root, store } = await folder(t), request = createRequest();
  await store.create(request, 'learner');
  const promises = createRequire(import.meta.url)('node:fs/promises');
  const original = recordPath(root, request.operationId), fixtureTime = new Date('2026-01-01T00:00:00.000Z');
  if (damage === 'restored-mtime') await promises.utimes(original, fixtureTime, fixtureTime);
  await store.create({ ...request, operationId: randomUUID() }, 'learner');
  const before = await promises.stat(original, { bigint: true });
  const record = JSON.parse(await readFile(original));
  const operationId = damage.startsWith('new-') ? randomUUID() : request.operationId;
  const path = recordPath(root, operationId);
  const bytes = canonical({ ...record, operationId, ...(damage === 'new-invalid-record' ? { revision: 'x'.repeat(64) } : { format: 3 }) });
  if (damage === 'replaced-invalid-format') {
    await promises.rename(original, original + '.retained');
  }
  await writeFile(path, bytes);
  if (damage === 'restored-mtime') {
    assert.equal(BigInt(Buffer.byteLength(bytes)), before.size, 'the edit keeps the same byte count');
    await promises.utimes(path, fixtureTime, fixtureTime);
    const after = await promises.stat(path, { bigint: true });
    assert.equal(after.mtimeNs, before.mtimeNs, 'the edit restores the exact modification time');
    assert.notEqual(after.ctimeNs, before.ctimeNs, 'the change time must invalidate the cache');
  }
  const documents = await readdir(join(root, 'Eget material'));
  await assert.rejects(store.create({ ...request, operationId: randomUUID() }, 'learner'),
    { code: 'UNREADABLE_OPERATION' });
  assert.deepEqual(await readdir(join(root, 'Eget material')), documents);
});

test('creation capacity refuses a cache hit changed while another record is validated', async t => {
  const { root, store } = await folder(t), first = createRequest(), second = createRequest();
  await store.create(first, 'learner');
  await store.create(second, 'learner');
  const cached = recordPath(root, first.operationId), uncached = recordPath(root, second.operationId);
  const record = JSON.parse(await readFile(cached)), documents = await readdir(join(root, 'Eget material'));
  const promises = createRequire(import.meta.url)('node:fs/promises'), original = promises.open;
  let changed = false, cachedReads = 0;
  promises.open = async (path, ...args) => {
    if (path === uncached && !changed) {
      changed = true;
      await writeFile(cached, canonical({ ...record, revision: 'x'.repeat(64) }));
    }
    const handle = await original(path, ...args);
    if (path === cached) {
      const read = handle.read.bind(handle);
      handle.read = async (...args) => { cachedReads++; return read(...args); };
    }
    return handle;
  };
  syncBuiltinESMExports();
  try { await assert.rejects(store.create(createRequest(), 'learner'), { code: 'UNSUPPORTED_FILE', effect: 'none' }); }
  finally { promises.open = original; syncBuiltinESMExports(); }
  assert.equal(changed, true);
  assert.equal(cachedReads, 0, 'the final metadata check protects an actual cache hit');
  assert.deepEqual(await readdir(join(root, 'Eget material')), documents);
});

test('creation record capacity permits record 1000 and refuses record 1001 without another document', async t => {
  const { root, store } = await folder(t), request = createRequest();
  await store.create(request, 'learner');
  const record = JSON.parse(await readFile(recordPath(root, request.operationId), 'utf8'));
  await Promise.all(Array.from({ length: 997 }, async () => {
    const operationId = randomUUID(); await writeFile(recordPath(root, operationId), canonical({ ...record, operationId }));
  }));
  await store.create({ ...request, operationId: randomUUID() }, 'learner');
  const directory = join(root, '_system/own-work/created'), existing = new Set(await readdir(directory));
  const promises = createRequire(import.meta.url)('node:fs/promises');
  const originals = { open: promises.open, lstat: promises.lstat, readFile: promises.readFile };
  const counts = { opens: 0, stats: 0, reads: 0 };
  const isExisting = path => typeof path === 'string' && dirname(path) === directory && existing.has(basename(path));
  promises.open = async (path, ...args) => {
    const handle = await originals.open(path, ...args);
    if (isExisting(path)) {
      counts.opens++;
      for (const [method, count] of [['stat', 'stats'], ['read', 'reads'], ['readFile', 'reads']]) {
        const original = handle[method].bind(handle);
        handle[method] = async (...args) => { counts[count]++; return original(...args); };
      }
    }
    return handle;
  };
  promises.lstat = async (path, ...args) => { if (isExisting(path)) counts.stats++; return originals.lstat(path, ...args); };
  promises.readFile = async (path, ...args) => { if (isExisting(path)) counts.reads++; return originals.readFile(path, ...args); };
  syncBuiltinESMExports();
  const creationStarted = performance.now();
  let last;
  try { last = await store.create({ ...request, operationId: randomUUID() }, 'learner'); }
  finally { Object.assign(promises, originals); syncBuiltinESMExports(); }
  t.diagnostic(`1000th creation: ${(performance.now() - creationStarted).toFixed(1)} ms; existing record operations: ${JSON.stringify(counts)}`);
  assert.equal(last.state, 'confirmed');
  for (const name of await readdir(directory)) existing.add(name);
  assert.equal(existing.size, 1000);
  const original = promises.open;
  let recordOpens = 0;
  promises.open = async (path, ...args) => {
    if (dirname(path) === directory && existing.has(basename(path))) recordOpens++;
    return original(path, ...args);
  };
  syncBuiltinESMExports();
  const started = performance.now();
  try { await assert.rejects(store.create({ ...request, operationId: randomUUID() }, 'learner'), { code: 'JOURNAL_CAPACITY', effect: 'none' }); }
  finally { promises.open = original; syncBuiltinESMExports(); }
  t.diagnostic(`full creation journal refusal: ${(performance.now() - started).toFixed(1)} ms; existing record opens: ${recordOpens}`);
  assert.equal(recordOpens, 0);
  assert.equal((await readdir(join(root, 'Eget material'))).length, 3);
  assert.equal((await store.create(request, 'learner')).state, 'confirmed');
  assert.equal(counts.reads, 2, 'only the newly confirmed record needs a bounded read and EOF');
});

for (const operationId of ['not-a-uuid', randomUUID()]) test(`creation replay refuses a record with ${operationId === 'not-a-uuid' ? 'an invalid' : 'another'} operation identity`, async t => {
  const { root, store } = await folder(t), request = createRequest();
  const saved = await store.create(request, 'learner');
  const path = recordPath(root, request.operationId), record = JSON.parse(await readFile(path, 'utf8'));
  await writeFile(path, canonical({ ...record, operationId }));
  await assert.rejects(store.create(request, 'learner'), { code: 'UNREADABLE_OPERATION', effect: 'unknown' });
  assert.deepEqual(await readdir(join(root, 'Eget material')), [saved.name]);
});

test('creation replay refuses invalid UTF-8 rather than expanding replacement characters on confirmation', async t => {
  const { root, store } = await folder(t), request = createRequest();
  const saved = await store.create(request, 'learner');
  const path = recordPath(root, request.operationId), bytes = await readFile(path);
  bytes[bytes.indexOf('"requestDigest":"') + Buffer.byteLength('"requestDigest":"')] = 0xff;
  await writeFile(path, bytes);
  await assert.rejects(store.create(request, 'learner'), { code: 'UNREADABLE_OPERATION', effect: 'unknown' });
  assert.deepEqual(await readdir(join(root, 'Eget material')), [saved.name]);
});

for (const state of ['prepared', 'confirmed']) for (const delta of [-1, 0, 1]) {
  test(`creation capacity with a ${state} record at the byte boundary ${delta >= 0 ? '+' : ''}${delta}`, async t => {
    const { root, store } = await folder(t), first = createRequest(), request = { ...createRequest(), title: 'Boundary note' };
    const initial = await captureCreation(store, first);
    const { saved: probe, required } = await captureCreation(store, request);
    await rm(recordPath(root, request.operationId)); await rm(join(root, 'Eget material', probe.name));
    const path = recordPath(root, first.operationId), record = JSON.parse(await readFile(path, 'utf8'));
    await writeFile(path, canonical(state === 'prepared' ? initial.prepared : record));
    const size = (await readFile(path)).length;
    const directory = join(root, '_system/own-work/created');
    const limit = (await store.describe('learner')).limits.creationJournalBytes;
    await writeFile(join(directory, 'capacity-padding'), Buffer.alloc(limit - size - required + delta));
    const promises = createRequire(import.meta.url)('node:fs/promises'), original = promises.open;
    let reads = 0;
    promises.open = async (name, ...args) => {
      const handle = await original(name, ...args);
      if (name === path) {
        const read = handle.read.bind(handle);
        handle.read = async (...args) => { const result = await read(...args); if (result.bytesRead) reads++; return result; };
      }
      return handle;
    };
    syncBuiltinESMExports();
    try {
      if (delta > 0) await assert.rejects(store.create(request, 'learner'), { code: 'JOURNAL_CAPACITY', effect: 'none' });
      else assert.equal((await store.create(request, 'learner')).state, 'confirmed');
    } finally { promises.open = original; syncBuiltinESMExports(); }
    assert.equal((await readdir(join(root, 'Eget material'))).length, delta > 0 ? 1 : 2);
    assert.equal(reads, 1, 'all existing record formats are validated');
  });
}

for (const damage of ['unreadable', 'resized', 'directory', 'padding-resized']) test(`creation near the byte boundary refuses record damage (${damage})`, async t => {
  const { root, store } = await folder(t), first = createRequest(), request = { ...createRequest(), title: 'Boundary note' };
  await store.create(first, 'learner');
  const { saved: probe, required } = await captureCreation(store, request);
  await rm(recordPath(root, request.operationId)); await rm(join(root, 'Eget material', probe.name));
  const path = recordPath(root, first.operationId), bytes = await readFile(path);
  const limit = (await store.describe('learner')).limits.creationJournalBytes;
  await writeFile(join(dirname(path), 'capacity-padding'), Buffer.alloc(limit - bytes.length - required));
  const promises = createRequire(import.meta.url)('node:fs/promises'), original = promises.open;
  await writeFile(path, bytes);
  let changed = false;
  promises.open = async (name, ...args) => {
    if (name === path && !changed) {
      changed = true;
      if (damage === 'padding-resized') await promises.appendFile(join(dirname(path), 'capacity-padding'), ' ');
      else if (damage === 'directory') { await rm(path); await promises.mkdir(path); }
      else await writeFile(path, damage === 'unreadable' ? Buffer.alloc(bytes.length, 'x') : Buffer.concat([bytes, Buffer.from(' ')]));
    }
    return original(name, ...args);
  };
  syncBuiltinESMExports();
  try { await assert.rejects(store.create(request, 'learner'), { code: ['unreadable', 'directory'].includes(damage) ? 'UNREADABLE_OPERATION' : 'UNSUPPORTED_FILE' }); }
  finally { promises.open = original; syncBuiltinESMExports(); }
  assert.equal(changed, true);
  assert.deepEqual(await readdir(join(root, 'Eget material')), ['Fabricated note.md']);
});

for (const occupied of [false, true]) test(`prepared create after interruption ${occupied ? 'preserves a different file at its name' : 'refuses a missing document without republishing'}`, async t => {
  const { root, ref, store } = await folder(t), request = createRequest();
  const path = join(root, 'Eget material/Fabricated note.md');
  const promises = createRequire(import.meta.url)('node:fs/promises'), original = promises.open;
  promises.open = async (name, ...args) => {
    if (await destinationMatches(name, path, leaf => leaf === 'Fabricated note.md' || publicationTemporary(leaf, 'Fabricated note.md'))) throw Object.assign(new Error('Injected interruption before document publication'), { code: 'EIO' });
    return original(name, ...args);
  };
  syncBuiltinESMExports();
  try { await assert.rejects(store.create(request, 'learner'), { code: 'IO_ERROR', effect: 'unknown' }); }
  finally { promises.open = original; syncBuiltinESMExports(); }
  assert.equal(JSON.parse(await readFile(recordPath(root, request.operationId), 'utf8')).state, 'prepared');
  if (occupied) await writeFile(path, 'Constructed external content.');
  const restarted = await OwnWorkStore.connectFolder(root, 'Eget material', ref);
  if (occupied) {
    assert.deepEqual(await restarted.inspectCreation(request.operationId, 'learner'), { state: 'unknown', effect: 'unknown' });
    await assert.rejects(restarted.create(request, 'learner'), { code: 'UNRESOLVED_OPERATION', effect: 'unknown' });
    assert.equal(await readFile(path, 'utf8'), 'Constructed external content.');
    assert.equal(JSON.parse(await readFile(recordPath(root, request.operationId), 'utf8')).state, 'prepared');
  } else {
    await assert.rejects(restarted.create(request, 'learner'), { code: 'NOT_FOUND', effect: 'none' });
    assert.deepEqual(JSON.parse(await readFile(recordPath(root, request.operationId))), { format: 2, state: 'deleted', operationId: request.operationId });
    await assert.rejects(restarted.create(request, 'learner'), { code: 'NOT_FOUND', effect: 'none' });
  }
  assert.deepEqual(await readdir(join(root, 'Eget material')), occupied ? ['Fabricated note.md'] : []);
});

async function folderClient(t, store, logged) {
  const identity = { name: 'folder-proof', version: '1', build: 'fixture' };
  const server = new McpServer(identity);
  const logging = logged ? installCallLogging(server.server, () => ({ path: store.root, identity: fs.lstatSync(store.root, { bigint: true }) }), 'fixture', async (_target, row) => { logged.push(row); }) : undefined;
  registerOwnWorkTools(server, identity, async () => store, 'learner', 'folder');
  server.registerTool('operation_lookup_sek', { inputSchema: operationLookupToolInput }, async request => {
    const reply = withPersonView(await operationLookup(request, 'fabricated', async () => store));
    return { ...(reply.ok ? {} : { isError: true }), structuredContent: reply, content: [{ type: 'text', text: JSON.stringify(reply) }] };
  });
  const sdk = new Client({ name: 'folder-proof-client', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await sdk.connect(clientTransport);
  sdk.flushLog = () => logging?.flush();
  cleanupAfterTest(t, () => sdk.close(), 'close');
  return sdk;
}

test('own_work_create describes UUIDs to the caller and gives the learner a plain invalid-save refusal', async t => {
  const { store, root } = await folder(t), sdk = await folderClient(t, store);
  const tool = (await sdk.listTools()).tools.find(tool => tool.name === 'own_work_create');
  assert.match(tool.description, /UUID.*caller generates.*one per new operation/);
  const reply = await sdk.callTool({ name: tool.name, arguments: { ...createRequest(), operationId: 'readable-operation' } });
  assert.equal(reply.isError, true);
  assert.equal(reply.structuredContent.code,'INVALID_INPUT');assert.equal(reply.structuredContent.effect,'none');
  for(const language of ['sv','en'])assert.doesNotMatch(reply.structuredContent.personTexts[language],/operationId|UUID/);
  assert.match(reply.structuredContent.personTexts.sv,/ogiltiga.*Inget har ändrats.*AI:n/s);
  assert.match(reply.structuredContent.personTexts.en,/invalid.*Nothing has changed.*AI/s);
  assert.deepEqual(await readdir(join(root, 'Eget material')), []);
});

for (const own of ['Eget material', 'Recorded own material']) test(`folder saves name the recorded destination only on confirmed outcomes (${own})`, async t => {
  const { root, store } = await folder(t, own), sdk = await folderClient(t, store);
  const call = async (name, args) => (await sdk.callTool({ name, arguments: args })).structuredContent;
  const create = { ...createRequest(), title: 'Testtext' };
  const saved = await call('own_work_create', create);
  assert.equal(saved.state, 'confirmed');
  assert.equal(saved.message, `Sparat: Testtext.md i ${own}.`);
  assert.equal((await call('own_work_create', create)).message, saved.message);
  const request = { target: saved.target, operationId: randomUUID(), expectedRevision: saved.revision,
    changes: { properties: { set: { title: 'Changed title' } } } };
  const committed = await call('own_work_commit', request);
  assert.equal(committed.state, 'confirmed');
  assert.equal(committed.message, `Ändringarna är sparade i ${own}.`);
  const noChange = await call('own_work_commit', { ...request, operationId: randomUUID(), expectedRevision: committed.receipt.resultingRevision });
  assert.equal(noChange.state, 'no_change');
  const conflict = await call('own_work_commit', { ...request, operationId: randomUUID(), changes: { properties: { set: { title: 'Conflict' } } } });
  assert.equal(conflict.state, 'conflict');
  const refused = await call('own_work_commit', { ...request, operationId: randomUUID(), expectedRevision: committed.receipt.resultingRevision, changes: { properties: { set: { sek: 'invalid' } } } });
  assert.equal(refused.ok, false);
  await rm(join(root, own, saved.name));
  const deleted = await call('own_work_commit', request), deletedCreate = await call('own_work_create', create);
  for (const reply of [deleted, deletedCreate]) {
    assert.equal(reply.code, 'NOT_FOUND'); assert.equal(reply.effect, 'none');
    assert.match(reply.message, /Den sparningen går inte att hitta/);
    assert.match(reply.personTexts.en, /That save cannot be found.*does not tell/);
  }
  assert.equal(Object.hasOwn(noChange, 'message'), false);
  assert.equal(refused.code, 'RESERVED_PROPERTY'); assert.equal(refused.message, refused.personTexts.sv);
  assert.equal(typeof refused.personTexts.en, 'string');
  assert.equal(conflict.ok, false); assert.equal(conflict.code, 'CONFLICT');
  assert.equal(conflict.message, conflict.personTexts.sv);
  assert.equal(conflict.message.includes('Ändringarna är sparade'), false);
  assert.equal(JSON.stringify([saved.message, committed.message]).includes(root), false);
});

for (const phase of ['journal', 'created', 'document']) {
  test(`Linux held-directory creation contains an ancestor swap during ${phase} writing`, { concurrency: false, skip: process.platform === 'win32' }, async t => {
    const { root, store } = await folder(t);
    const saved = await store.create(createRequest(), 'learner');
    const directory = join(root, phase === 'document' ? 'Eget material' : `_system/own-work/${phase}`);
    const outside = join(root, '..', 'outside'), moved = directory + '-held';
    fs.mkdirSync(outside);
    const original = fs.promises.open, originalRename = fs.promises.rename, platform = Object.getOwnPropertyDescriptor(process, 'platform');
    const directories = new Map();
    let swapped = false, outcome;
    fs.promises.open = async function(path, flags, ...rest) {
      const relative = /^\/proc\/self\/fd\/(\d+)\/(.+)$/.exec(String(path));
      const parent = relative ? directories.get(Number(relative[1])) : undefined;
      if (!swapped && (String(path).startsWith(directory + '/') || parent === directory) && (flags & fs.constants.O_EXCL)) {
        fs.renameSync(directory, moved); fs.symlinkSync(outside, directory); swapped = true;
      }
      const selected = parent && platform.value !== 'linux' ? join(parent === directory && swapped ? moved : parent, relative[2]) : path;
      const handle = await original.call(this, selected, flags, ...rest);
      if (flags & fs.constants.O_DIRECTORY) directories.set(handle.fd, String(path));
      return handle;
    };
    const mapped = pathname => {
      const relative = /^\/proc\/self\/fd\/(\d+)\/(.+)$/.exec(String(pathname));
      const parent = relative && directories.get(Number(relative[1]));
      return parent && platform.value !== 'linux' ? join(parent === directory && swapped ? moved : parent, relative[2]) : pathname;
    };
    fs.promises.rename = (from, to) => originalRename(mapped(from), mapped(to));
    syncBuiltinESMExports();
    try {
      Object.defineProperty(process, 'platform', { ...platform, value: 'linux' });
      const operation = phase === 'journal'
        ? store.commit({ target: saved.target, operationId: randomUUID(), expectedRevision: saved.revision,
            changes: { properties: { set: { title: 'Fabricated changed title' } } } }, 'learner')
        : store.create({ ...createRequest(), title: 'Another fabricated note' }, 'learner');
      outcome = await operation.then(value => ({ value }), error => ({ error }));
    } finally {
      Object.defineProperty(process, 'platform', platform); fs.promises.open = original; fs.promises.rename = originalRename; syncBuiltinESMExports();
    }
    assert.equal(swapped, true);
    assert.deepEqual(await readdir(outside), []);
    assert.ok(outcome.error);
  });
}

for (const entry of ['symlink', 'long-path']) test(`Windows creation scan preserves a ${entry} path refusal`, { concurrency: false, skip: process.platform === 'win32' }, async t => {
  const { root, store } = await folder(t);
  await store.create(createRequest(), 'learner');
  // Isolate the scan policy from the host's unavailable Windows lock helper.
  store.lock = async () => async () => {};
  const directory = join(root, '_system/own-work/created');
  if (entry === 'symlink') fs.symlinkSync(join(root, 'Eget material'), join(directory, 'Fabricated link'));
  else {
    const length = Math.max(1, 261 - directory.length - 1);
    assert.ok(length <= 255, 'The long-path fixture must fit in one filesystem component');
    const path = join(directory, 'f'.repeat(length));
    assert.ok(path.length > 260);
    await writeFile(path, 'Fabricated padding');
  }
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  try {
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    await assert.rejects(store.create(createRequest(), 'learner'), { code: 'UNSAFE_PATH', effect: 'none' });
  } finally { Object.defineProperty(process, 'platform', platform); }
});

for (const missing of [true, false]) test(`Linux held-directory open preserves the ${missing ? 'missing procfs refusal' : 'ordinary I/O failure'}`, { concurrency: false, skip: process.platform === 'win32' }, async t => {
  const { store } = await folder(t), original = fs.promises.open;
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  let attempted = false;
  fs.promises.open = async (path, ...args) => {
    if (String(path).startsWith('/proc/self/fd/')) {
      attempted = true;
      throw Object.assign(new Error('Fabricated held-directory failure'), { code: missing ? 'ENOENT' : 'EIO' });
    }
    return original(path, ...args);
  };
  syncBuiltinESMExports();
  try {
    Object.defineProperty(process, 'platform', { ...platform, value: 'linux' });
    await assert.rejects(store.create(createRequest(), 'learner'), missing
      ? { code: 'WRITER_UNAVAILABLE', message: 'Saving requires access to the held directory through procfs.' }
      : { code: 'IO_ERROR' });
  } finally {
    Object.defineProperty(process, 'platform', platform); fs.promises.open = original; syncBuiltinESMExports();
  }
  assert.equal(attempted, true);
});


test('id-only creation lookup is private, pure and settles a published lost reply after restart', async t => {
  const { root, ref, store } = await folder(t), request = createRequest();
  assert.equal(await store.inspectCreation(request.operationId, 'learner'), null);
  store.fault = phase => { if (phase === 'after_create_confirmed') throw Error('Fabricated lost reply'); };
  await assert.rejects(store.create(request, 'learner'), { code: 'IO_ERROR' });
  store.fault = undefined;
  const restarted = await OwnWorkStore.connectFolder(root, 'Eget material', ref);
  const path = recordPath(root, request.operationId), before = await readFile(path);
  const saved = await restarted.inspectCreation(request.operationId, 'learner');
  assert.equal(saved.operationId, request.operationId); assert.equal(saved.state, 'confirmed');
  assert.equal(JSON.stringify(saved).includes(request.text.trim()), false);
  for (const actor of ['observer', 'ai']) {
    assert.deepEqual(await restarted.inspectCreation(request.operationId, actor), { state: 'unknown', effect: 'unknown' });
    assert.deepEqual(await restarted.inspectCreation(randomUUID(), actor), { state: 'unknown', effect: 'unknown' });
  }
  assert.deepEqual(await readFile(path), before);
  await rm(join(root, 'Eget material/Fabricated note.md'));
  await assert.rejects(restarted.inspectCreation(request.operationId, 'learner'), { code: 'NOT_FOUND' });
  assert.deepEqual(await readFile(path), before, 'lookup does not rewrite deleted records');
  await assert.rejects(restarted.create(request, 'learner'), { code: 'NOT_FOUND' });
  await assert.rejects(restarted.inspectCreation(request.operationId, 'learner'), { code: 'NOT_FOUND' });
});

test('creation receipts retain their outcome, revision, time and producing instance across replay and restart', async t => {
  const { root, ref, store } = await folder(t), request = createRequest();
  const producingInstance = randomUUID();
  const saved = await store.create(request, 'learner', producingInstance);
  const record = JSON.parse(await readFile(recordPath(root, request.operationId)));
  assert.deepEqual(saved.receipt, {
    caller: { route: 'client', client: 'stdio' }, operationId: request.operationId, requestDigest: record.requestDigest, outcome: 'confirmed',
    code: null, reason: null, currentRevision: null, beforeRevision: null, revision: saved.revision,
    ref: workspaceReadRef(`Eget material/${saved.name}`), name: saved.name, at: record.at, actor: 'learner', instance: producingInstance, workspace: ref, scan: null, folder: null,
  });
  assert.match(saved.receipt.at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  const restarted = await OwnWorkStore.connectFolder(root, 'Eget material', ref);
  assert.deepEqual((await restarted.create(request, 'learner', randomUUID())).receipt, saved.receipt);
  const before = await readFile(recordPath(root, request.operationId));
  const looked = await operationLookup({ operationId: request.operationId }, 'fabricated-current-envelope', async () => restarted);
  assert.equal(looked.instance, 'fabricated-current-envelope');
  assert.deepEqual(looked.receipt, saved.receipt);
  assert.deepEqual(await readFile(recordPath(root, request.operationId)), before);
  assert.equal(JSON.stringify(looked).includes(request.text.trim()), false);
  await fs.promises.rename(join(root, 'Eget material', saved.name), join(root, 'Eget material/Renamed.md'));
  await restarted.commit({ target: saved.target, operationId: randomUUID(), expectedRevision: saved.revision,
    changes: { properties: { set: { title: 'Fabricated later title' } } } }, 'learner');
  assert.deepEqual((await restarted.inspectCreation(request.operationId, 'learner')).receipt, saved.receipt,
    'a renamed and subsequently edited file keeps the original creation receipt');
});

test('legacy creation records keep their native confirmation without invented receipt observations', async t => {
  const { root, ref, store } = await folder(t), request = createRequest();
  const saved = await store.create(request, 'learner'), path = recordPath(root, request.operationId);
  const { at, instance, name, ref: originalRef, ...legacy } = JSON.parse(await readFile(path));
  await writeFile(path, canonical(legacy));
  const before = await readFile(path), restarted = await OwnWorkStore.connectFolder(root, 'Eget material', ref);
  for (const reply of [await operationLookup({ operationId: request.operationId }, randomUUID(), async () => restarted), await restarted.create(request, 'learner')]) {
    assert.equal(reply.state, 'confirmed'); assert.equal(reply.revision, saved.revision);
    assert.equal(Object.hasOwn(reply, 'receipt'), false);
    assert.ok(reply.receiptUnavailable.sv); assert.ok(reply.receiptUnavailable.en);
  }
  assert.deepEqual(await readFile(path), before);
});

test('a retained creation selector can carry a receipt without inventing an older time or instance', async t => {
  const { root, store } = await folder(t), request = createRequest();
  const saved = await store.create(request, 'learner'), path = recordPath(root, request.operationId);
  const { at, instance, ...known } = JSON.parse(await readFile(path));
  await writeFile(path, canonical(known));
  const before = await readFile(path);
  const looked = await operationLookup({ operationId: request.operationId }, randomUUID(), async () => store);
  assert.deepEqual(looked.receipt, { ...saved.receipt, at: null, instance: null });
  assert.deepEqual(await readFile(path), before);
});

for (const state of ['prepared', 'confirmed']) {
  test(`creation accounting accepts a ${state} record from another own folder`, async t => {
    const { root, ref, store } = await folder(t), request = createRequest();
    if (state === 'prepared') {
      store.fault = phase => { if (phase === 'after_create_prepared') throw Error('Fabricated interruption'); };
      await assert.rejects(store.create(request, 'learner'), { effect: 'unknown' });
      store.fault = undefined;
    } else await store.create(request, 'learner');
    const path = recordPath(root, request.operationId), before = await readFile(path);
    const other = await OwnWorkStore.connectFolder(root, 'Osorterat', ref);
    const saved = await other.create({ ...createRequest(), title: 'Other folder note' }, 'learner');
    assert.equal(saved.state, 'confirmed'); assert.equal(saved.folder, 'Osorterat');
    assert.equal(saved.receipt.ref, workspaceReadRef('Osorterat/Other folder note.md'));
    assert.deepEqual(await readFile(path), before);
    assert.equal((await store.create({ ...createRequest(), title: 'Original folder note' }, 'learner')).state, 'confirmed');
    assert.deepEqual(await readFile(path), before);
  });
}

for (const [label, damage] of [['invalid time', { at: 'private text' }], ['invalid instance', { instance: 'private text' }],
  ['missing time', { at: undefined }], ['missing instance', { instance: undefined }],
  ['invalid ref', { ref: 'private text' }], ['mismatching name', { name: 'Other.md' }],
  ['internal ref', { ref: workspaceReadRef('_system/Fabricated note.md') }],
  ['ref without a folder', { ref: workspaceReadRef('Fabricated note.md') }],
  ['ref outside the workspace', { ref: `sek-entry:${Buffer.from('../Fabricated note.md').toString('base64url')}` }]]) {
  test(`creation receipt metadata rejects ${label}`, async t => {
    const { root, store } = await folder(t), request = createRequest();
    await store.create(request, 'learner');
    const path = recordPath(root, request.operationId), record = JSON.parse(await readFile(path));
    await writeFile(path, JSON.stringify({ ...record, ...damage }));
    const reply = await operationLookup({ operationId: request.operationId }, randomUUID(), async () => store);
    assert.equal(reply.code, 'UNREADABLE_OPERATION'); assert.equal(reply.effect, 'unknown');
    assert.equal(JSON.stringify(reply).includes('private text'), false);
  });
}

test('id-only creation lookup keeps an absent prepared file unknown without publishing it', async t => {
  const { root, store } = await folder(t), request = createRequest();
  store.fault = phase => { if (phase === 'after_create_prepared') throw Error('Fabricated interruption'); };
  await assert.rejects(store.create(request, 'learner'), { code: 'IO_ERROR' });
  store.fault = undefined;
  const path = recordPath(root, request.operationId), before = await readFile(path);
  assert.deepEqual(await store.inspectCreation(request.operationId, 'learner'), { state: 'unknown', effect: 'unknown' });
  assert.deepEqual(await readFile(path), before); assert.deepEqual(await readdir(join(root, 'Eget material')), []);
});

test('family lookup keeps a prepared creation unknown even when its published document is unreadable', async t => {
  const { root, store } = await folder(t), sdk = await folderClient(t, store), request = createRequest();
  store.fault = phase => { if (phase === 'after_create_published') throw Error('Fabricated interrupted save'); };
  await assert.rejects(store.create(request, 'learner'), { effect: 'unknown' });
  const path = recordPath(root, request.operationId), before = await readFile(path);
  const document = join(root, 'Eget material/Fabricated note.md');
  await writeFile(document, '---\nsek: [broken\n');
  const reply = (await sdk.callTool({ name: 'operation_lookup_sek', arguments: { operationId: request.operationId } })).structuredContent;
  assert.equal(reply.code, 'UNKNOWN'); assert.equal(reply.effect, 'unknown');
  assert.deepEqual(await readFile(path), before);
  assert.equal(await readFile(document, 'utf8'), '---\nsek: [broken\n');
});

test('creation preserves Swedish names, canonical collisions and existing names on replay', async t => {
  const { root, ref, store } = await folder(t);
  const first = { ...createRequest(), title: 'Årlig läsning – övning' };
  const saved = await store.create(first, 'learner');
  assert.equal(saved.name, 'Årlig läsning – övning.md');
  const second = await store.create({ ...first, operationId: randomUUID(), title: first.title.toLowerCase() }, 'learner');
  assert.equal(second.name, 'årlig läsning – övning 2.md');
  const third = await store.create({ ...first, operationId: randomUUID(), title: first.title.normalize('NFD') }, 'learner');
  assert.equal(third.name, 'Årlig läsning – övning 3.md');
  const restarted = await OwnWorkStore.connectFolder(root, 'Eget material', ref);
  assert.deepEqual(await restarted.create(first, 'learner'), saved);
  const oldName = 'Arlig lasning.md';
  await fs.promises.rename(join(root, 'Eget material', saved.name), join(root, 'Eget material', oldName));
  assert.equal((await restarted.create(first, 'learner')).name, oldName, 'existing names are never renamed');
});

test('prepared creation validates and replays a Unicode destination name', async t => {
  const { root, ref, store } = await folder(t), request = { ...createRequest(), title: 'Övning åäö' };
  store.fault = phase => { if (phase === 'after_create_published') throw Error('Fabricated lost reply'); };
  await assert.rejects(store.create(request, 'learner'), { code: 'IO_ERROR' });
  store.fault = undefined;
  const record = JSON.parse(await readFile(recordPath(root, request.operationId)));
  assert.equal(record.name, 'Övning åäö.md');
  const restarted = await OwnWorkStore.connectFolder(root, 'Eget material', ref);
  assert.equal((await restarted.create(request, 'learner')).name, record.name);
  assert.deepEqual(await readdir(join(root, 'Eget material')), [record.name]);
});

test('new titles share a word-boundary stem and retain collision suffixes', async t => {
  const { root, store } = await folder(t), stem = 'x'.repeat(90);
  const first = await store.create({ ...createRequest(), title: stem + ' dividedword' }, 'learner');
  const second = await store.create({ ...createRequest(), title: stem + ' dividedwordlonger' }, 'learner');
  assert.equal(first.name, stem + '.md');
  assert.equal(second.name, stem + ' 2.md');
  assert.deepEqual((await readdir(join(root, 'Eget material'))).sort(), [first.name, second.name].sort());
});

test('an earlier mid-word filename and its recorded receipt survive read, commit and replay', async t => {
  const { root, ref, store } = await folder(t);
  const creation = { ...createRequest(), title: 'x'.repeat(90) + ' dividedword' };
  const saved = await store.create(creation, 'learner');
  // Fabricate the destination and creation record produced by the earlier 100-code-point cut.
  const oldName = 'x'.repeat(90) + ' dividedwo.md';
  if (saved.name !== oldName) await fs.promises.rename(join(root, 'Eget material', saved.name), join(root, 'Eget material', oldName));
  const path = recordPath(root, creation.operationId), record = JSON.parse(await readFile(path));
  record.name = oldName; record.ref = workspaceReadRef('Eget material/' + oldName);
  await writeFile(path, canonical(record));
  const recordedBytes = await readFile(path);
  const restarted = await OwnWorkStore.connectFolder(root, 'Eget material', ref);
  const before = await restarted.read(saved.target, 'learner');
  assert.equal(before.properties.title, creation.title);
  const historical = await restarted.create(creation, 'learner');
  assert.equal(historical.name, oldName);
  assert.equal(historical.receipt.name, oldName);
  assert.equal(historical.receipt.ref, record.ref);
  const edit = { target: saved.target, operationId: randomUUID(), expectedRevision: before.revision,
    changes: { blocks: [{ id: before.blocks[0].id, text: 'Fabricated later text.\n' }] } };
  const committed = await restarted.commit(edit, 'learner');
  assert.equal(committed.state, 'confirmed');
  assert.equal(committed.receipt.name, oldName);
  const reopened = await OwnWorkStore.connectFolder(root, 'Eget material', ref);
  assert.equal((await reopened.read(saved.target, 'learner')).blocks[0].text, 'Fabricated later text.\n');
  assert.deepEqual(await reopened.commit(edit, 'learner'), committed);
  assert.deepEqual(await reopened.create(creation, 'learner'), historical);
  assert.deepEqual(await readFile(path), recordedBytes);
  assert.deepEqual(await readdir(join(root, 'Eget material')), [oldName]);
});

for (const title of ['~$Fabricated', '~$', '~$ ~$x', '~$.~$x']) test('creation makes a saveable name before recording ' + title, async t => {
  const { root, store } = await folder(t), request = { ...createRequest(), title };
  const saved = await store.create(request, 'learner');
  assert.equal(saved.state, 'confirmed');
  assert.ok(!saved.name.startsWith('~$'));
  assert.deepEqual(await store.create(request, 'learner'), saved);
  assert.equal((await readdir(join(root, '_system/own-work/created'))).length, 1);
});

test('an unsaveable final name leaves no prepared record', async t => {
  const { root, store } = await folder(t);
  const safePath = store.safePath.bind(store);
  store.safePath = async name => {
    if (name === 'Eget material/Fabricated note.md') throw Object.assign(new Error('Fabricated name refusal'), { code: 'UNSAFE_PATH' });
    return safePath(name);
  };
  await assert.rejects(store.create(createRequest(), 'learner'), { effect: 'none' });
  assert.deepEqual(await readdir(join(root, '_system/own-work/created')), []);
});

for (const [first, second] of [['Fss', 'Fß'], ['Fσ', 'Fς'], ['Fs', 'Fſ']]) test(`creation asks the file system about ${first} / ${second} collisions`, async t => {
  const { root, store } = await folder(t);
  await store.create({ ...createRequest(), title: first }, 'learner');
  try { await fs.promises.lstat(join(root, 'Eget material', second + '.md')); }
  catch (error) { if (error.code === 'ENOENT') return t.skip('This file system distinguishes these names'); throw error; }
  const request = { ...createRequest(), title: second };
  const saved = await store.create(request, 'learner');
  assert.equal(saved.name, second + ' 2.md');
  assert.deepEqual(await store.create(request, 'learner'), saved);
});

for (const [title, name] of [['ab\u202Ecd', 'abcd.md'], ['a\u200b\u030a', 'å.md'], ['\u200B\u2066', 'Utan titel.md'], ['a\ud800b\udc00', 'ab.md']]) test('unsafe title characters do not reach the saved name ' + name, async t => {
  const { root, store } = await folder(t);
  const saved = await store.create({ ...createRequest(), title }, 'learner');
  assert.equal(saved.name, name);
  assert.deepEqual(await readdir(join(root, 'Eget material')), [name]);
  assert.equal((await store.read(saved.target, 'learner')).properties.title, title);
});


test('an unknown creation reply declares a lookup bound to its retained id', async t => {
  const { root, store } = await folder(t), sdk = await folderClient(t, store), request = createRequest();
  store.fault = phase => { if (phase === 'after_create_published') throw Error('Fabricated lost reply'); };
  const reply = (await sdk.callTool({ name: 'own_work_create', arguments: request })).structuredContent;
  assert.equal(reply.effect, 'unknown');
  const action = reply.actions?.[0];
  assert.equal(action?.kind, 'lookup'); assert.equal(action.operationId, request.operationId);
  assert.equal(action.tool, 'operation_lookup_sek');
  assert.deepEqual(action.args, { operationId: request.operationId });
  assert.equal(Object.hasOwn(action, 'operationIdField'), false);
  assert.equal(JSON.stringify(action).includes(request.text.trim()), false);
  const pending = (await sdk.callTool({ name: action.tool, arguments: action.args })).structuredContent;
  assert.equal(pending.code, 'UNKNOWN');
  await rm(join(root, 'Eget material/Fabricated note.md'));
  assert.equal((await sdk.callTool({ name: action.tool, arguments: action.args })).structuredContent.effect, 'unknown');
});

test('creation lookup returns the family refusal envelope for malformed ids', async t => {
  const { store } = await folder(t), sdk = await folderClient(t, store);
  for (const args of [{ operationId: 'bad' }, {}, { operationId: 17 }, { operationId: randomUUID(), extra: true }]) {
    const reply = await sdk.callTool({ name: 'operation_lookup_sek', arguments: args });
    assert.equal(reply.isError, true);
    assert.equal(reply.structuredContent?.code, 'INVALID_INPUT');
    assert.equal(reply.structuredContent.effect, 'none');
    assert.ok(reply.structuredContent.personTexts.sv); assert.ok(reply.structuredContent.personTexts.en);
  }
});

for (const damage of ['invalid-format', 'damaged-json']) test(`a new creation refused by ${damage} evidence has no effect`, async t => {
  const { root, store } = await folder(t), first = createRequest();
  await store.create(first, 'learner');
  await writeFile(recordPath(root, first.operationId), damage === 'invalid-format' ? JSON.stringify({ format: 3 }) : '{');
  const request = createRequest();
  await assert.rejects(store.create(request, 'learner'), { code: 'UNREADABLE_OPERATION', effect: 'none' });
  await assert.rejects(readFile(recordPath(root, request.operationId)), { code: 'ENOENT' });
});

for (const kind of ['created-format-1', 'created-unversioned', 'journal-format-1', 'journal-unversioned', 'current-damaged', 'future-format', 'damaged-json']) {
  test(`unreadable ${kind} records give truthful advice without using their contents`, async t => {
    const { root, store } = await folder(t), first = createRequest();
    const saved = await store.create(first, 'learner'), sdk = await folderClient(t, store);
    const path = kind.startsWith('journal') ? join(root, '_system/own-work/journal', first.operationId + '.json') : recordPath(root, first.operationId);
    const current = JSON.parse(await readFile(recordPath(root, first.operationId)));
    const oldCreation = Object.fromEntries(['state', 'operationId', 'actor', 'requestDigest', 'target', 'name', 'revision'].map(key => [key, current[key]]));
    oldCreation.bytes = (await readFile(join(root, 'Eget material', saved.name))).toString('base64');
    const oldJournal = { state: 'confirmed', operationId: first.operationId, actor: 'learner', target: saved.target,
      requestDigest: current.requestDigest, beforeRevision: saved.revision, resultingRevision: saved.revision,
      request: { text: 'Fabricated private old request' }, beforeBytes: oldCreation.bytes, afterBytes: oldCreation.bytes,
      receipt: { text: 'Fabricated private old receipt' } };
    const value = kind.startsWith('journal') ? oldJournal : oldCreation;
    const bytes = kind === 'damaged-json' ? '{' : JSON.stringify(kind === 'current-damaged' ? { ...current, revision: 'broken', bytes: oldCreation.bytes }
      : kind === 'future-format' ? { ...value, format: 3 } : kind.endsWith('format-1') ? { ...value, format: 1 } : value);
    await writeFile(path, bytes);
    const before = await snapshot(root), request = { ...first, operationId: randomUUID() };
    const tool = kind.startsWith('journal') ? 'own_work_commit' : 'own_work_create';
    const args = tool === 'own_work_commit' ? { operationId: request.operationId, target: saved.target, expectedRevision: saved.revision,
      changes: { properties: { set: { title: 'Fabricated changed title' } } } } : request;
    const reply = (await sdk.callTool({ name: tool, arguments: args })).structuredContent;
    assert.equal(reply.code, 'UNREADABLE_OPERATION'); assert.equal(reply.effect, 'none');
    const older = kind.startsWith('created-') || kind.startsWith('journal-');
    assert.deepEqual(reply.personTexts, older ? {
      sv: 'Den här studiemappen skapades av en äldre version. Inga filer har ändrats. Du kan sätta upp en ny studiemapp och kopiera över dina filer.',
      en: 'This study folder was made by an older version. No files were changed. You can set up a new study folder and copy your files over.',
    } : {
      sv: 'En sparpost kan inte läsas. Det går inte att bekräfta uppgifterna om den tidigare sparningen.',
      en: 'A save record cannot be read. The details of the earlier save cannot be confirmed.',
    });
    assert.equal(reply.message, reply.personTexts.sv);
    assert.equal(JSON.stringify(reply).includes('Fabricated private'), false);
    const lookup = (await sdk.callTool({ name: kind.startsWith('journal') ? 'own_work_operation_read' : 'operation_lookup_sek',
      arguments: kind.startsWith('journal') ? { target: saved.target, operationId: first.operationId } : { operationId: first.operationId } })).structuredContent;
    assert.equal(lookup.code, 'UNREADABLE_OPERATION'); assert.equal(lookup.effect, 'unknown');
    assert.deepEqual(lookup.personTexts, {
      sv: reply.personTexts.sv + ' Det går inte att avgöra om den tidigare sparningen blev klar. Leta efter filen i studiemappen.',
      en: reply.personTexts.en + ' It is not possible to tell whether the earlier save completed. Look for the file in your study folder.',
    });
    assert.equal(lookup.message, lookup.personTexts.sv);
    assert.equal(JSON.stringify(lookup).includes('Fabricated private'), false);
    assert.deepEqual(await snapshot(root), before);
  });
}


for (const state of ['refused', 'conflict']) for (const first of ['short', 'full']) {
  test(`a 0.0.8 ${state} record gives older-folder advice with the ${first} record listed first`, async t => {
    const { root, store } = await folder(t), saved = await store.create(createRequest(), 'learner');
    const sdk = await folderClient(t, store), journal = join(root, '_system/own-work/journal');
    const shortId = randomUUID(), fullId = randomUUID();
    // The retired 0.0.8 refusal and digest-only conflict envelopes have no request or bytes.
    const common = { state, target: saved.target, operationId: shortId, actor: 'learner', requestDigest: 'a'.repeat(64) };
    const short = state === 'refused' ? { ...common, code: 'INVALID_BLOCK_TEXT', effect: 'none' }
      : { ...common, beforeRevision: saved.revision, proposedRevision: 'b'.repeat(64), observedRevision: saved.revision };
    const bytes = (await readFile(join(root, 'Eget material', saved.name))).toString('base64');
    const full = { state: 'confirmed', target: saved.target, operationId: fullId, actor: 'learner', requestDigest: 'c'.repeat(64),
      request: { text: 'Fabricated private old request' }, beforeRevision: saved.revision, resultingRevision: saved.revision,
      beforeBytes: bytes, afterBytes: bytes, receipt: { text: 'Fabricated private old receipt' } };
    for (const record of [short, full]) await writeFile(join(journal, record.operationId + '.json'), JSON.stringify(record));
    const before = await snapshot(root), original = fs.promises.readdir;
    const order = (first === 'short' ? [shortId, fullId] : [fullId, shortId]).map(id => id + '.json');
    let scans = 0, reply;
    fs.promises.readdir = async (path, ...args) => {
      if (path === journal && !args.length) { scans++; return order; }
      return original(path, ...args);
    }; syncBuiltinESMExports();
    try {
      reply = (await sdk.callTool({ name: 'own_work_commit', arguments: { target: saved.target, operationId: randomUUID(),
        expectedRevision: saved.revision, changes: { properties: { set: { title: 'Fabricated changed title' } } } } })).structuredContent;
    } finally { fs.promises.readdir = original; syncBuiltinESMExports(); }
    assert.ok(scans > 0, 'The commit must inspect the supplied record order');
    assert.equal(reply.code, 'UNREADABLE_OPERATION'); assert.equal(reply.effect, 'none');
    assert.deepEqual(reply.personTexts, {
      sv: 'Den här studiemappen skapades av en äldre version. Inga filer har ändrats. Du kan sätta upp en ny studiemapp och kopiera över dina filer.',
      en: 'This study folder was made by an older version. No files were changed. You can set up a new study folder and copy your files over.',
    });
    assert.equal(reply.message, reply.personTexts.sv);
    assert.equal(JSON.stringify(reply).includes('Fabricated private'), false);
    assert.deepEqual(await snapshot(root), before);
  });
}

for (const damage of ['invalid-format', 'damaged-json']) test(`commit iteration and refusal accounting reject ${damage} records`, async t => {
  const { root, store } = await folder(t), saved = await store.create(createRequest(), 'learner');
  const badId = randomUUID(), path = join(root, '_system/own-work/journal', badId + '.json');
  const bad = damage === 'invalid-format' ? JSON.stringify({ format: 3, operationId: badId }) : '{';
  await writeFile(path, bad);
  const names = await readdir(join(root, '_system/own-work/journal'));
  const before = await readFile(join(root, 'Eget material', saved.name));
  const request = { operationId: randomUUID(), target: saved.target, expectedRevision: saved.revision,
    changes: { properties: { set: { title: 'Fabricated changed title' } } } };
  await assert.rejects(store.commit(request, 'learner'), { code: 'UNREADABLE_OPERATION', effect: 'none' });
  await assert.rejects(store.usage(), { code: 'UNREADABLE_OPERATION', effect: 'none' });
  assert.equal(await store.recordRefusal({ format: 2, state: 'refused', target: saved.target, operationId: request.operationId,
    actor: 'learner', requestDigest: 'a'.repeat(64), code: 'INVALID_BLOCK_TEXT', effect: 'none' }), false);
  assert.deepEqual(await readFile(join(root, 'Eget material', saved.name)), before);
  assert.deepEqual(await readdir(join(root, '_system/own-work/journal')), names);
  assert.equal(await readFile(path, 'utf8'), bad);
});


test('own-work absence text distinguishes file access from unavailable save history', async t => {
  const { store } = await folder(t), sdk = await folderClient(t, store);
  const target = { serviceId: 'sekundanten', workspaceId: store.layout.storeId, objectId: randomUUID() };
  for (const [name, args] of [
    ['own_work_read', { target }],
    ['own_work_operation_read', { target, operationId: randomUUID() }],
    ['own_work_commit', { target, operationId: randomUUID(), expectedRevision: 'a'.repeat(64), changes: { properties: { set: { title: 'Fabricated' } } } }],
  ]) {
    const reply = (await sdk.callTool({ name, arguments: args })).structuredContent;
    assert.equal(reply.code, 'NOT_FOUND'); assert.equal(reply.effect, 'none');
    if (name === 'own_work_read') assert.deepEqual(reply.personTexts, {
      sv: 'Texten hittades inte i den valda mappen. Den kan ha flyttats eller tagits bort. Titta i din studiemapp och be AI:n välja kursen och mappen där texten finns nu innan du försöker igen.',
      en: 'The text was not found in the selected folder. It may have been moved or deleted. Look in your study folder and ask the AI to select the course and folder where the text is now before trying again.',
    });
    else { assert.match(reply.personTexts.sv, /Den sparningen går inte att hitta/); assert.match(reply.personTexts.en, /That save cannot be found.*does not tell/); }
    assert.equal(reply.message, reply.personTexts.sv);
  }
});


test('an unavailable creation name has plain person text and leaves no record', async t => {
  const { root, store } = await folder(t), sdk = await folderClient(t, store);
  for (let index = 1; index <= 100; index++) await writeFile(join(root, 'Eget material', 'Fabricated note' + (index === 1 ? '' : ' ' + index) + '.md'), 'Fabricated collision.');
  const reply = (await sdk.callTool({ name: 'own_work_create', arguments: createRequest() })).structuredContent;
  assert.equal(reply.code, 'NAME_UNAVAILABLE'); assert.equal(reply.effect, 'none');
  assert.ok(reply.message); assert.ok(reply.personTexts.sv); assert.ok(reply.personTexts.en);
  assert.deepEqual(await readdir(join(root, '_system/own-work/created')), []);
});

for (const location of ['journal', 'fold-equal']) test(`unsafe ${location} link does not blame the save name`, { skip: process.platform === 'win32' }, async t => {
  const { root, store } = await folder(t), sdk = await folderClient(t, store);
  await fs.promises.mkdir(join(root, '_system/own-work/created'), { recursive: true });
  const path = location === 'journal' ? join(root, '_system/own-work/created/Fabricated link') : join(root, 'Eget material/Fss.md');
  await fs.promises.symlink(join(root, 'Eget material'), path);
  if (location === 'fold-equal' && !await fs.promises.lstat(join(root, 'Eget material/Fß.md')).catch(() => undefined))
    return t.skip('This file system distinguishes the fold-equal names');
  const reply = (await sdk.callTool({ name: 'own_work_create', arguments: { ...createRequest(), ...(location === 'fold-equal' ? { title: 'Fß' } : {}) } })).structuredContent;
  assert.equal(reply.code, 'UNSAFE_PATH'); assert.equal(reply.effect, 'none');
  assert.equal(JSON.stringify(reply).includes('filnamn'), false);
});

test('unreadable creation replies carry only the relevant notice', async t => {
  const { root, store } = await folder(t), sdk = await folderClient(t, store), request = createRequest();
  await store.create(request, 'learner');
  await writeFile(recordPath(root, request.operationId), '{');
  for (const [name, args] of [['own_work_create', request], ['operation_lookup_sek', { operationId: request.operationId }]]) {
    const reply = (await sdk.callTool({ name, arguments: args })).structuredContent;
    assert.equal(reply.code, 'UNREADABLE_OPERATION');
    assert.equal(reply.effect, 'unknown');
    assert.equal(Object.hasOwn(reply, 'saveNameUnavailable'), false);
    assert.ok(reply.personTexts.en);
  }
});

test('family creation lookup takes no writer lock and changes neither records nor documents', async t => {
  const { root, store } = await folder(t), sdk = await folderClient(t, store), request = createRequest();
  const saved = await store.create(request, 'learner');
  const path = recordPath(root, request.operationId), bytes = await readFile(path);
  const document = join(root, 'Eget material', saved.name), text = await readFile(document);
  const names = await readdir(join(root, '_system/own-work'));
  store.lock = async () => { throw Error('Lookup must not take the writer lock'); };
  assert.equal((await sdk.callTool({ name: 'operation_lookup_sek', arguments: { operationId: request.operationId } })).structuredContent.state, 'confirmed');
  assert.deepEqual(await readFile(path), bytes); assert.deepEqual(await readFile(document), text);
  assert.deepEqual(await readdir(join(root, '_system/own-work')), names);
});

test('family lookup never denies a saved creation when its document identity is duplicated', async t => {
  const { root, store } = await folder(t), request = createRequest();
  const saved = await store.create(request, 'learner');
  await writeFile(join(root, 'Eget material/Copy.md'), await readFile(join(root, 'Eget material', saved.name)));
  const reply = await operationLookup({ operationId: request.operationId }, 'fabricated', async () => store);
  assert.equal(reply.code, 'UNKNOWN'); assert.equal(reply.effect, 'unknown');
  assert.equal(Object.hasOwn(reply, 'reason'), false);
  assert.deepEqual(reply.actions[0].args, { operationId: request.operationId });
});

test('family lookup of a deleted creation stays unknown when another save changes its scan', async t => {
  const { root, ref, store } = await folder(t), request = createRequest();
  const saved = await store.create(request, 'learner'), path = recordPath(root, request.operationId), before = await readFile(path);
  await rm(join(root, 'Eget material', saved.name));
  const writer = await OwnWorkStore.connectFolder(root, 'Eget material', ref);
  const original = fs.promises.readdir;
  let savedDuringScan = false;
  fs.promises.readdir = async (name, ...args) => {
    const entries = await original(name, ...args);
    if (!savedDuringScan && name === join(root, 'Eget material')) {
      savedDuringScan = true;
      await writer.create({ ...createRequest(), title: 'Another note' }, 'learner');
    }
    return entries;
  };
  syncBuiltinESMExports();
  let reply;
  try { reply = await operationLookup({ operationId: request.operationId }, 'fabricated', async () => store); }
  finally { fs.promises.readdir = original; syncBuiltinESMExports(); }
  assert.equal(savedDuringScan, true);
  assert.equal(reply.code, 'UNKNOWN'); assert.equal(reply.effect, 'unknown');
  assert.deepEqual(reply.actions[0].args, { operationId: request.operationId });
  assert.ok(reply.personTexts.sv); assert.ok(reply.personTexts.en); assert.equal(reply.message, reply.personTexts.sv);
  assert.equal(JSON.stringify(reply).includes(request.text.trim()), false);
  assert.deepEqual(await readFile(path), before);
});

test('family lookup refuses unreadable creation evidence without reporting absence or leaking bytes', async t => {
  const { root, store } = await folder(t), sdk = await folderClient(t, store), request = createRequest();
  await store.create(request, 'learner');
  const path = recordPath(root, request.operationId), bytes = await readFile(path);
  const original = fs.promises.open;
  let attempted = false;
  fs.promises.open = async (name, ...args) => {
    if (await destinationMatches(name, path, leaf => leaf === request.operationId + '.json')) {
      attempted = true;
      throw Object.assign(Error('Fabricated private record read failure'), { code: 'EACCES' });
    }
    return original(name, ...args);
  };
  syncBuiltinESMExports();
  try {
    const reply = (await sdk.callTool({ name: 'operation_lookup_sek', arguments: { operationId: request.operationId } })).structuredContent;
    assert.equal(reply.code, 'UNREADABLE_OPERATION'); assert.equal(reply.effect, 'unknown');
    assert.ok(reply.personTexts.sv); assert.ok(reply.personTexts.en);
    assert.equal(JSON.stringify(reply).includes(request.text.trim()), false);
    assert.equal(JSON.stringify(reply).includes('private record'), false);
  } finally { fs.promises.open = original; syncBuiltinESMExports(); }
  assert.equal(attempted, true); assert.deepEqual(await readFile(path), bytes);
});


test('unlocked creation lookup between prepare and publication stays unknown', async t => {
  const { root, store } = await folder(t), request = createRequest();
  const open = fs.promises.open, path = join(root, 'Eget material/Fabricated note.md');
  let prepared = false, observed;
  store.fault = phase => { if (phase === 'after_create_prepared') prepared = true; };
  fs.promises.open = async (name, ...args) => {
    if (prepared && !observed && await destinationMatches(name, path, leaf => leaf === 'Fabricated note.md' || publicationTemporary(leaf, 'Fabricated note.md'))) {
      observed = await store.inspectCreation(request.operationId, 'learner');
    }
    return open(name, ...args);
  };
  syncBuiltinESMExports();
  try {
    assert.equal((await store.create(request, 'learner')).state, 'confirmed');
  } finally { fs.promises.open = open; syncBuiltinESMExports(); }
  assert.deepEqual(observed, { state: 'unknown', effect: 'unknown' });
});

for (const historical of [{ route: 'client', client: 'stdio' }, undefined, { route: 'ai', client: 'old-client' }, { route: 'teacher', client: 'old-shell' }]) {
  test(`creation recovery keeps the prepared caller: ${JSON.stringify(historical)}`, async t => {
    const { root, ref, store } = await folder(t), request = createRequest();
    store.fault = phase => { if (phase === 'after_create_published') throw Error('Fabricated interruption'); };
    await assert.rejects(store.create(request, 'learner'), { effect: 'unknown' });
    const path = recordPath(root, request.operationId), record = JSON.parse(await readFile(path));
    if (historical) record.caller = historical; else delete record.caller;
    await writeFile(path, canonical(record));
    const other = await OwnWorkStore.connectFolder(root, 'Eget material', ref, undefined, { route: 'client', client: 'recovery-client' });
    if (historical?.route !== 'client') {
      const before = await readFile(path);
      await assert.rejects(other.create(request, 'learner'), { code: 'NOT_FOUND', effect: 'none' });
      assert.deepEqual(await readFile(path), before); return;
    }
    const saved = await other.create(request, 'learner');
    assert.deepEqual(saved.receipt.caller, historical);
    assert.equal(Object.hasOwn(saved.receipt, 'caller'), historical !== undefined);
    const events = await readRows(join(root, '_system/logs/events.jsonl'));
    assert.deepEqual(events.at(-1).caller, historical);
    assert.equal(Object.hasOwn(events.at(-1), 'caller'), historical !== undefined);
  });
}

for (const historical of [{ route: 'client', client: 'stdio' }, undefined, { route: 'ai', client: 'old-client' }]) {
  test(`commit recovery keeps the prepared caller: ${JSON.stringify(historical)}`, async t => {
    const { root, ref, store } = await folder(t), saved = await store.create(createRequest(), 'learner');
    const request = { target: saved.target, operationId: randomUUID(), expectedRevision: saved.revision,
      changes: { properties: { set: { title: 'Fabricated recovered title' } } } };
    store.fault = phase => { if (phase === 'after_published') throw Error('Fabricated interruption'); };
    await assert.rejects(store.commit(request, 'learner'), { effect: 'unknown' });
    const path = join(root, '_system/own-work/journal', request.operationId + '.json'), record = JSON.parse(await readFile(path));
    if (historical) record.caller = historical; else delete record.caller;
    await writeFile(path, canonical(record));
    const other = await OwnWorkStore.connectFolder(root, 'Eget material', ref, undefined, { route: 'client', client: 'recovery-client' });
    if (historical?.route !== 'client') {
      const before = await readFile(path);
      await assert.rejects(other.recover(saved.target, request.operationId, 'learner'), { code: 'NOT_FOUND', effect: 'none' });
      assert.deepEqual(await readFile(path), before); return;
    }
    const recovered = await other.recover(saved.target, request.operationId, 'learner');
    assert.equal(recovered.state, 'confirmed'); assert.deepEqual(recovered.receipt.caller, historical);
    assert.equal(Object.hasOwn(recovered.receipt, 'caller'), historical !== undefined);
    const events = await readRows(join(root, '_system/logs/events.jsonl'));
    assert.deepEqual(events.at(-1).caller, historical);
    assert.equal(Object.hasOwn(events.at(-1), 'caller'), historical !== undefined);
  });
}

test('own-work list opens each real document a constant number of times as the folder grows', async t => {
  const { root, ref, store } = await folder(t);
  const saved = await store.create(createRequest(), 'learner');
  const original = await readFile(join(root, 'Eget material', saved.name), 'utf8');
  const promises = createRequire(import.meta.url)('node:fs/promises'), open = promises.open;
  let total = 1;
  for (const count of [26, 101, 201, 401]) {
    for (; total < count; total++) await writeFile(join(root, 'Eget material', `Fabricated ${total}.md`), original.replaceAll(saved.target.objectId, randomUUID()));
    const opened = new Map();
    promises.open = async (path, ...args) => {
      const handle = await open(path, ...args);
      if (typeof path === 'string' && dirname(path) === join(root, 'Eget material')) opened.set(path, (opened.get(path) ?? 0) + 1);
      return handle;
    };
    syncBuiltinESMExports();
    const documents = [];
    let cursor, documentOpens = 0;
    const started = performance.now();
    try {
      do {
        opened.clear();
        const listed = await store.list(ref.slice(10), 'learner', { cursor });
        documentOpens += [...opened.values()].reduce((sum, n) => sum + n, 0);
        documents.push(...listed.documents);
        assert.equal(opened.size, count);
        // Each page scans the catalogue for duplicates; the exact per-document cost stays constant per page.
        const opensPerDocument = process.platform === 'win32' ? 4 : 1;
        assert.ok([...opened.values()].every(n => n === opensPerDocument), 'each document has a constant open count, without rescanning for every row');
        cursor = listed.nextCursor;
        assert.equal(listed.truncated, cursor !== undefined);
      } while (cursor !== undefined);
    }
    finally { promises.open = open; syncBuiltinESMExports(); }
    t.diagnostic(`${count} real texts: ${(performance.now() - started).toFixed(1)} ms; ${documentOpens} document opens across all pages`);
    assert.equal(documents.length, count);
    assert.equal(new Set(documents.map(document => document.path)).size, count);
    assert.ok(documents.every(document => document.editable && document.role === 'master' && /^[a-f0-9]{64}$/.test(document.revision)));
  }
});

test('copied own-work files remain named with a bilingual warning and refuse ambiguous reads and writes', async t => {
  const { root, ref, store } = await folder(t), saved = await store.create(createRequest(), 'learner');
  const path = join(root, 'Eget material', saved.name), bytes = await readFile(path);
  const copy = join(root, 'Eget material/Fabricated copy.md');
  await writeFile(copy, bytes);
  const sdk = await folderClient(t, store);
  const listed = (await sdk.callTool({ name: 'own_work_list', arguments: { workspaceId: ref } })).structuredContent;
  assert.equal(listed.ok, true);
  assert.deepEqual(listed.documents.map(item => item.name).sort(), ['Fabricated copy.md', saved.name].sort());
  assert.ok(listed.documents.every(item => item.target.objectId === saved.target.objectId && item.editable === false && item.path.startsWith('Eget material/')));
  assert.match(listed.personTexts.sv, /samma identitet.*förlorat.*Behåll.*ta bort/s);
  assert.match(listed.personTexts.en, /same identity.*Nothing is lost.*Keep.*remove the copy/s);
  assert.ok(listed.personView.textFields.includes('/personTexts'));
  const refused = (await sdk.callTool({ name: 'own_work_read', arguments: { target: saved.target } })).structuredContent;
  assert.equal(refused.ok, false); assert.equal(refused.code, 'DUPLICATE_IDENTITY'); assert.equal(refused.effect, 'none');
  assert.deepEqual(refused.personTexts, listed.personTexts);
  const request = { target: saved.target, operationId: randomUUID(), expectedRevision: saved.revision, changes: { properties: { set: { title: 'Do not overwrite' } } } };
  const commit = (await sdk.callTool({ name: 'own_work_commit', arguments: request })).structuredContent;
  assert.equal(commit.code, 'DUPLICATE_IDENTITY'); assert.equal(commit.effect, 'none');
  assert.deepEqual(await readFile(path), bytes); assert.deepEqual(await readFile(copy), bytes);
  await rm(copy);
  assert.equal((await store.list(ref.slice(10), 'learner')).documents.length, 1);
  assert.equal((await store.read(saved.target, 'learner')).revision, saved.revision);
});

for(const damage of ['malformed YAML','unclosed header'])test(`a saved file with ${damage} remains named and readable neighbours remain available`,async t=>{
  const {root,ref,store}=await folder(t),saved=await store.create(createRequest(),'learner');
  const neighbour=await store.create({...createRequest(),operationId:randomUUID(),title:'Fabricated healthy neighbour'},'learner');
  const path=join(root,'Eget material',saved.name),original=await readFile(path,'utf8');
  const damaged=damage==='malformed YAML' ? original.replace(/^title:.*$/m,'title: [') : original.replace(/\n---\n/,'\n');
  assert.notEqual(damaged,original);await writeFile(path,damaged);await writeFile(join(root,'Eget material/Ordinary note.md'),'# Fabricated ordinary note\n');
  const before=await snapshot(root),sdk=await folderClient(t,store);
  const listed=(await sdk.callTool({name:'own_work_list',arguments:{workspaceId:ref}})).structuredContent;
  assert.equal(listed.ok,true);assert.deepEqual(listed.documents.map(row=>row.name).sort(),[saved.name,neighbour.name].sort());
  const row=listed.documents.find(row=>row.name===saved.name);
  assert.equal(row.path,`Eget material/${saved.name}`);assert.equal(row.editable,false);
  assert.deepEqual(row.diagnostics,[damage==='malformed YAML'?'MALFORMED_YAML':'FRONTMATTER_UNCLOSED']);
  for(const invented of ['target','revision','title'])assert.equal(Object.hasOwn(row,invented),false,`Damaged metadata cannot invent ${invented}`);
  assert.match(listed.personTexts.sv,/filer.*inte.*läsas.*textredigerare.*början/s);
  assert.match(listed.personTexts.en,/files.*cannot.*read.*text editor.*start/s);assert.equal(listed.personView.firstSentence,'/personTexts');
  const refused=(await sdk.callTool({name:'own_work_read',arguments:{target:saved.target}})).structuredContent;
  assert.equal(refused.code,'UNREADABLE_DOCUMENT');assert.equal(refused.effect,'none');
  assert.match(refused.personTexts.sv,/filer.*inte.*läsas.*textredigerare.*början/s);assert.match(refused.personTexts.en,/files.*cannot.*read.*text editor.*start/s);
  const healthy=(await sdk.callTool({name:'own_work_read',arguments:{target:neighbour.target}})).structuredContent;
  assert.equal(healthy.ok,true);assert.equal(healthy.document.revision,neighbour.revision);
  const history=(await sdk.callTool({name:'operation_lookup_sek',arguments:{operationId:saved.operationId}})).structuredContent;
  assert.equal(history.code,'UNKNOWN');assert.equal(history.effect,'unknown','A damaged header never proves deletion');
  assert.deepEqual(await snapshot(root),before,'Listing, reads and pure historical lookup change neither documents nor journals');
  await writeFile(path,original);
  const restored=(await sdk.callTool({name:'own_work_list',arguments:{workspaceId:ref}})).structuredContent;
  assert.equal(restored.documents.find(row=>row.name===saved.name).editable,true);assert.equal(Object.hasOwn(restored,'personTexts'),false);
  assert.equal((await store.read(saved.target,'learner')).revision,saved.revision);
});

test('recovery sweeps a dead pending text without publishing it and settles the unchanged edit', async t => {
  const { root, store } = await folder(t), saved = await store.create(createRequest(), 'learner');
  const path = join(root, 'Eget material', saved.name), bytes = await readFile(path);
  const req = { target: saved.target, operationId: randomUUID(), expectedRevision: saved.revision, changes: { properties: { set: { title: 'Unpublished fixture' } } } };
  store.fault = phase => { if (phase === 'after_prepared') throw Error('Fabricated interruption'); };
  await assert.rejects(store.commit(req, 'learner'), { effect: 'unknown' }); store.fault = undefined;
  const pending = join(root, 'Eget material', `.replacement-${randomUUID()}`); await writeFile(pending, 'Fabricated pending text.\n');
  for (let attempt = 0; attempt < 2; attempt++) {
    const settled = await store.recover(req.target, req.operationId, 'learner');
    assert.equal(settled.state, 'refused'); assert.equal(settled.code, 'NOT_SAVED'); assert.equal(settled.effect, 'none');
  }
  assert.deepEqual(await readFile(path), bytes); await assert.rejects(readFile(pending), { code: 'ENOENT' });
});

test('stale edits return a plain conflict receipt and log an error without publishing', async t => {
  const { root, store } = await folder(t), saved = await store.create(createRequest(), 'learner');
  const events = [], sdk = await folderClient(t, store, events);
  const stale = { target: saved.target, operationId: randomUUID(), expectedRevision: saved.revision, changes: { properties: { set: { title: 'My unsaved draft' } } } };
  const other = await store.commit({ ...stale, operationId: randomUUID(), changes: { properties: { set: { title: 'Another writer' } } } }, 'learner');
  const path = join(root, 'Eget material', saved.name), bytes = await readFile(path);
  const raw = await sdk.callTool({ name: 'own_work_commit', arguments: stale }), reply = raw.structuredContent;
  assert.equal(raw.isError, true); assert.equal(reply.ok, false); assert.equal(reply.state, 'conflict');
  assert.equal(reply.code, 'CONFLICT'); assert.equal(reply.effect, 'none');
  assert.equal(reply.currentRevision, other.receipt.resultingRevision);
  assert.equal(Object.hasOwn(reply, 'revision'), false);
  assert.match(reply.personTexts.sv, /annan.*ändrat.*Inget.*sparats.*Läs/s);
  assert.match(reply.personTexts.en, /Someone else.*changed.*Nothing.*saved.*Read/s);
  assert.equal(reply.receipt.outcome, 'conflict'); assert.equal(reply.receipt.code, 'CONFLICT');
  assert.equal(reply.receipt.currentRevision, reply.currentRevision);
  assert.equal(reply.receipt.revision, reply.receipt.beforeRevision);
  assert.equal(reply.receipt.operationId, stale.operationId);
  assert.ok(reply.personView.textFields.includes('/personTexts'));
  await sdk.flushLog();
  const row = events.find(row => row.tool === 'own_work_commit');
  assert.equal(row.outcome, 'error'); assert.equal(row.code, 'CONFLICT'); assert.equal(Object.hasOwn(row, 'path'), false);
  assert.deepEqual(await readFile(path), bytes);
  const replay = (await sdk.callTool({ name: 'own_work_commit', arguments: stale })).structuredContent;
  assert.deepEqual(replay.receipt, reply.receipt);
  const historical = (await sdk.callTool({ name: 'operation_lookup_sek', arguments: { operationId: stale.operationId } })).structuredContent;
  assert.deepEqual(historical.personTexts, reply.personTexts);
});

test('declared id-only lookup settles edits with their original receipt and caller after restart', async t => {
  const { root, ref, store } = await folder(t), saved = await store.create(createRequest(), 'learner');
  const originalCaller = { route: 'shell', client: 'fabricated-original-editor' };
  const writer = await OwnWorkStore.connectFolder(root, 'Eget material', ref, undefined, originalCaller);
  const request = { target: saved.target, operationId: randomUUID(), expectedRevision: saved.revision, changes: { properties: { set: { title: 'Fabricated edited heading' } } } };
  const committed = await writer.commit(request, 'learner');
  const restarted = await OwnWorkStore.connectFolder(root, 'Eget material', ref, undefined, { route: 'shell', client: 'fabricated-second-client' });
  const path = join(root, '_system/own-work/journal', request.operationId + '.json'), before = await readFile(path);
  const sdk = await folderClient(t, restarted);
  const reply = (await sdk.callTool({ name: 'operation_lookup_sek', arguments: { operationId: request.operationId } })).structuredContent;
  assert.equal(reply.ok, true); assert.equal(reply.state, 'confirmed');
  assert.deepEqual(reply.receipt, committed.receipt); assert.deepEqual(reply.receipt.caller, originalCaller);
  assert.equal(JSON.stringify(reply).includes('Fabricated edited heading'), false);
  assert.deepEqual(await readFile(path), before);
  assert.equal(await restarted.inspectSavedOperation(request.operationId, 'observer'), null);
  const conflict = await writer.commit({ ...request, operationId: randomUUID() }, 'learner');
  const settled = await operationLookup({ operationId: conflict.operationId }, 'fabricated', async () => restarted);
  assert.equal(settled.ok, true); assert.equal(settled.state, 'conflict');
  assert.deepEqual(settled.receipt, conflict.receipt); assert.equal(settled.effect, 'none');
  assert.equal(settled.code, 'CONFLICT'); assert.equal(settled.currentRevision, conflict.currentRevision);
});

test('id-only lookup stays unknown when an id belongs to both a creation and an edit', async t => {
  const { store } = await folder(t), request = createRequest(), saved = await store.create(request, 'learner');
  await store.commit({ target: saved.target, operationId: request.operationId, expectedRevision: saved.revision, changes: { properties: { set: { title: 'Fabricated edit with reused ID' } } } }, 'learner');
  const reply = await operationLookup({ operationId: request.operationId }, 'fabricated', async () => store);
  assert.equal(reply.ok, false); assert.equal(reply.code, 'UNKNOWN'); assert.equal(reply.effect, 'unknown');
  assert.equal(Object.hasOwn(reply, 'receipt'), false);
});

for (const text of ['Changed without a final newline', 'Changed with a final newline\n', '']) {
  test(`create and commit agree on a final newline: ${JSON.stringify(text)}`, async t => {
    const { root, store } = await folder(t), sdk = await folderClient(t, store);
    const create = { ...createRequest(), text };
    const created = (await sdk.callTool({ name: 'own_work_create', arguments: create })).structuredContent;
    assert.equal(created.state, 'confirmed');
    const expected = text.endsWith('\n') ? text : text + '\n';
    const first = await store.read(created.target, 'learner');
    assert.equal(first.blocks[0].text, expected);
    // Use a distinct starting block so the commit must actually publish normalised bytes.
    const alternate = await store.create({ ...createRequest(), title: 'Alternate fixture' }, 'learner');
    const before = await store.read(alternate.target, 'learner');
    const request = { target: alternate.target, operationId: randomUUID(), expectedRevision: alternate.revision, changes: { blocks: [{ id: before.blocks[0].id, text }] } };
    const saved = (await sdk.callTool({ name: 'own_work_commit', arguments: request })).structuredContent;
    assert.equal(saved.state, 'confirmed');
    const read = await store.read(alternate.target, 'learner');
    assert.equal(read.blocks[0].text, expected); assert.deepEqual(read.blocks[0].diagnostics, []);
    assert.equal(read.revision, saved.receipt.resultingRevision);
    const bytes = await readFile(join(root, 'Eget material', alternate.name));
    assert.deepEqual((await store.commit(request, 'learner')).receipt, saved.receipt);
    assert.deepEqual(await readFile(join(root, 'Eget material', alternate.name)), bytes);
    const noChange = await store.commit({ ...request, operationId: randomUUID(), expectedRevision: read.revision }, 'learner');
    assert.equal(noChange.state, 'no_change');
  });
}

for (const text of ['Carriage\rreturn', 'CRLF\r\n']) test(`create and commit explain refused carriage returns: ${JSON.stringify(text)}`, async t => {
  const { root, store } = await folder(t), sdk = await folderClient(t, store);
  const created = (await sdk.callTool({ name: 'own_work_create', arguments: { ...createRequest(), text } })).structuredContent;
  assert.equal(created.ok, false); assert.equal(created.code, 'INVALID_LINE_ENDINGS'); assert.equal(created.effect, 'none');
  assert.match(created.personTexts.sv, /vagnretur/); assert.match(created.personTexts.sv, /LF/);
  assert.match(created.personTexts.en, /carriage return/); assert.match(created.personTexts.en, /LF/);
  assert.deepEqual(await readdir(join(root, 'Eget material')), []);
  const saved = await store.create(createRequest(), 'learner'), before = await store.read(saved.target, 'learner');
  const path = join(root, 'Eget material', saved.name), bytes = await readFile(path);
  const request = { target: saved.target, operationId: randomUUID(), expectedRevision: saved.revision, changes: { blocks: [{ id: before.blocks[0].id, text }] } };
  const committed = (await sdk.callTool({ name: 'own_work_commit', arguments: request })).structuredContent;
  assert.equal(committed.ok, false); assert.equal(committed.code, 'INVALID_LINE_ENDINGS'); assert.equal(committed.effect, 'none');
  assert.deepEqual(committed.personTexts, created.personTexts);
  assert.deepEqual(await readFile(path), bytes);
  const replay = (await sdk.callTool({ name: 'own_work_commit', arguments: request })).structuredContent;
  assert.equal(replay.code, committed.code); assert.deepEqual(replay.personTexts, committed.personTexts);
});

test('text normalisation keeps reserved block markers refused without changing a file', async t => {
  const { root, store } = await folder(t), text = `<!-- sek:block:${randomUUID()}:start -->\n`;
  await assert.rejects(store.create({ ...createRequest(), text }, 'learner'), { code: 'INVALID_BLOCK_TEXT', effect: 'none' });
  const saved = await store.create(createRequest(), 'learner'), read = await store.read(saved.target, 'learner');
  const path = join(root, 'Eget material', saved.name), bytes = await readFile(path);
  await assert.rejects(store.commit({ target: saved.target, operationId: randomUUID(), expectedRevision: saved.revision, changes: { blocks: [{ id: read.blocks[0].id, text }] } }, 'learner'), { code: 'INVALID_BLOCK_TEXT', effect: 'none' });
  assert.deepEqual(await readFile(path), bytes);
});

test('an unknown edit id describes missing save evidence while the document remains readable and writable', async t => {
  const { root, store } = await folder(t), saved = await store.create(createRequest(), 'learner');
  const operationId = randomUUID(), bytes = await readFile(join(root, 'Eget material', saved.name));
  const answer = await operationLookup({ operationId }, randomUUID(), async () => store);
  assert.equal(answer.code, 'NOT_FOUND'); assert.equal(answer.effect, 'none');
  assert.match(answer.personTexts.en, /That save cannot be found/); assert.match(answer.personTexts.en, /does not tell/);
  assert.match(answer.personTexts.sv, /sparning/);
  assert.deepEqual(await readFile(join(root, 'Eget material', saved.name)), bytes);
  assert.equal((await store.commit({ target: saved.target, operationId: randomUUID(), expectedRevision: saved.revision,
    changes: { properties: { set: { title: 'A fresh edit' } } } }, 'learner')).state, 'confirmed');
});

test('refused edit receipts are complete and historical lookups retain their person text', async t => {
  const { store } = await folder(t), saved = await store.create(createRequest(), 'learner');
  const doc = await store.read(saved.target, 'learner');
  const request = { target: saved.target, operationId: randomUUID(), expectedRevision: saved.revision,
    changes: { blocks: [{ id: doc.blocks[0].id, text: 'Invalid\rtext' }] } };
  await assert.rejects(store.commit(request, 'learner'), { code: 'INVALID_LINE_ENDINGS', recorded: true });
  const observed = await store.inspectSavedOperation(request.operationId, 'learner');
  for (const key of ['operationId', 'requestDigest', 'outcome', 'code', 'reason', 'beforeRevision', 'currentRevision', 'revision', 'ref', 'name', 'at', 'actor', 'instance', 'workspace', 'scan'])
    assert.equal(Object.hasOwn(observed.receipt, key), true, key);
  assert.equal(observed.receipt.reason, null); assert.equal(observed.receipt.beforeRevision, null);
  assert.equal(observed.receipt.currentRevision, null); assert.equal(observed.receipt.revision, null);
  assert.equal(typeof observed.receipt.at, 'string'); assert.equal(typeof observed.receipt.instance, 'string');
  assert.equal(observed.receipt.workspace, `workspace:${saved.target.workspaceId}`);
});

test('a hand-renamed file keeps receipt time and instance when only its path cannot be represented', { skip: process.platform === 'win32' }, async t => {
  const { root, store } = await folder(t), saved = await store.create(createRequest(), 'learner');
  await fs.promises.rename(join(root, 'Eget material', saved.name), join(root, 'Eget material', 'Renamed\tfile.md'));
  const instance = randomUUID();
  const answer = await store.commit({ target: saved.target, operationId: randomUUID(), expectedRevision: saved.revision,
    changes: { properties: { set: { title: 'Renamed by hand' } } } }, 'learner', instance);
  assert.equal(answer.state, 'confirmed'); assert.equal(answer.receipt.ref, null); assert.equal(answer.receipt.name, null);
  assert.equal(typeof answer.receipt.at, 'string'); assert.equal(answer.receipt.instance, instance);
});


for (const phase of ['before_prepared', 'settlement']) test(`real stdio journal I/O failure has bilingual prose: ${phase}`, { skip: process.platform === 'win32' }, async t => {
  const { root, store } = await folder(t), saved = await store.create(createRequest(), 'learner');
  const journal = join(root, '_system/own-work/journal'), before = await readFile(join(root, 'Eget material', saved.name));
  const preload = join(dirname(root), 'journal-fault.mjs'), logs = await checkoutDiagnostics(t, 'journal-fault-');
  await writeFile(preload, `
    import fs from 'node:fs';
    import { OwnWorkStore } from ${JSON.stringify(pathToFileURL(join(process.cwd(), 'dist/own-work-store.js')).href)};
    const commit = OwnWorkStore.prototype.commit;
    OwnWorkStore.prototype.commit = async function (...args) {
      if (${JSON.stringify(phase)} === 'before_prepared') fs.chmodSync(${JSON.stringify(journal)}, 0o500);
      else this.fault = phase => { if (phase === 'after_prepared') {
        fs.chmodSync(${JSON.stringify(journal)}, 0o500);
        throw Object.assign(Error('Fabricated I/O failure'), { code: 'EIO' });
      } };
      return commit.apply(this, args);
    };
  `);
  const transport = new StdioClientTransport({ command: process.execPath,
    args: ['--import', pathToFileURL(preload).href, join(process.cwd(), 'dist/index.js'), '--bundle', join(process.cwd(), 'method-manifest.json'),
      '--workspace-parent', dirname(root), '--log-dir', logs],
    env: { ...process.env, SEKUNDANTEN_STATE_DIR: join(dirname(root), 'state') }, stderr: 'pipe' });
  transport.stderr.on('data', () => {});
  const client = new Client({ name: 'journal-fault-test', version: '1' });
  cleanupAfterTest(t, () => client.close(), 'close');
  cleanupAfterTest(t, () => fs.promises.chmod(journal, 0o700), 'close');
  await client.connect(transport);
  const request = { target: saved.target, operationId: randomUUID(), expectedRevision: saved.revision,
    changes: { properties: { set: { title: 'Unsaved fixture' } } } };
  const answer = (await client.callTool({ name: 'own_work_commit', arguments: request })).structuredContent;
  assert.equal(answer.code, 'IO_ERROR'); assert.equal(answer.effect, 'unknown');
  assert.equal(typeof answer.personTexts.sv, 'string'); assert.equal(typeof answer.personTexts.en, 'string');
  assert.equal(answer.personView.firstSentence, '/personTexts');
  assert.deepEqual(await readFile(join(root, 'Eget material', saved.name)), before);
});

test('a refused client own-work read has a first sentence while successful reads keep their native view', async t => {
  const { store } = await folder(t), sdk = await folderClient(t, store), saved = await store.create(createRequest(), 'learner');
  const failed = (await sdk.callTool({ name: 'own_work_read', arguments: { target: { ...saved.target, objectId: randomUUID() } } })).structuredContent;
  assert.equal(failed.ok, false); assert.equal(failed.personView?.firstSentence, '/personTexts');
  const read = (await sdk.callTool({ name: 'own_work_read', arguments: { target: saved.target } })).structuredContent;
  assert.equal(read.ok, true); assert.equal(read.personView, undefined);
});

test('a fresh save closes foreign-route prepared history without exposing that history', async t => {
  const { root, ref, store } = await folder(t), saved = await store.create(createRequest(), 'learner');
  const request = { target: saved.target, operationId: randomUUID(), expectedRevision: saved.revision,
    changes: { properties: { set: { title: 'Interrupted client edit' } } } };
  store.fault = phase => { if (phase === 'after_prepared') throw Error('Fabricated interruption'); };
  await assert.rejects(store.commit(request, 'learner'), { effect: 'unknown' }); store.fault = undefined;
  const record = join(root, '_system/own-work/journal', request.operationId + '.json'), original = JSON.parse(await readFile(record));
  const peer = await OwnWorkStore.connectFolder(root, 'Eget material', ref, undefined, { route: 'shell', client: 'fixture-other-route' });
  const sdk = await folderClient(t, peer);
  const reply = (await sdk.callTool({ name: 'own_work_commit', arguments: { ...request, operationId: randomUUID() } })).structuredContent;
  assert.equal(reply.state, 'confirmed'); assert.equal(reply.blockingOperationId, undefined);
  const closed = JSON.parse(await readFile(record)); assert.equal(closed.state, 'refused'); assert.equal(closed.code, 'NOT_SAVED');
  for (const key of ['target', 'caller', 'actor', 'requestDigest']) assert.deepEqual(closed[key], original[key]);
  await assert.rejects(peer.inspect(request.target, request.operationId, 'learner'), { code: 'NOT_FOUND' });
  assert.equal((await store.inspect(request.target, request.operationId, 'learner')).code, 'NOT_SAVED');
  assert.equal((await peer.create({ operationId: randomUUID(), title: 'Separate saved text', text: 'The text kept in the client.' }, 'learner')).state, 'confirmed');
  assert.deepEqual(JSON.parse(await readFile(record)), closed);
});

test('a fresh current-revision commit closes divergent prepared history without blocking or claiming confirmation',async t=>{
  const {root,store}=await folder(t),saved=await store.create(createRequest(),'learner');
  const path=join(root,'Eget material',saved.name),old={target:saved.target,operationId:randomUUID(),expectedRevision:saved.revision,changes:{properties:{set:{title:'Unpublished old title'}}}};
  store.fault=phase=>{if(phase==='after_prepared')throw Error('Fabricated interruption');};await assert.rejects(store.commit(old,'learner'),{effect:'unknown'});store.fault=undefined;
  const original=JSON.parse(await readFile(join(root,'_system/own-work/journal',old.operationId+'.json'),'utf8'));
  const external=Buffer.from((await readFile(path,'utf8')).replace('title: Fabricated note','title: Edited outside the service'));assert.notEqual(hash(external),saved.revision);await writeFile(path,external);
  const fresh={...old,operationId:randomUUID(),expectedRevision:hash(external),changes:{properties:{set:{title:'New explicit choice'}}}};
  assert.equal((await store.commit(fresh,'learner')).state,'confirmed');
  assert.equal((await store.read(saved.target,'learner')).properties.title,'New explicit choice');
  const historical=await store.inspect(saved.target,old.operationId,'learner');assert.equal(historical.state,'unknown');assert.equal(historical.effect,'unknown');assert.equal(historical.receipt,undefined);
  assert.equal((await store.inspectSavedOperation(old.operationId,'learner')).state,'unknown');
  const closed=JSON.parse(await readFile(join(root,'_system/own-work/journal',old.operationId+'.json'),'utf8'));assert.equal(closed.state,'unconfirmed');
  for(const key of ['target','caller','actor','requestDigest','beforeRevision','resultingRevision'])assert.deepEqual(closed[key],original[key]);
  assert.equal((await store.recover(saved.target,old.operationId,'learner')).state,'unknown');
});

test('a fresh current-revision commit sweeps a dead temporary on every acquisition of a warm store',async t=>{
  const {root,store}=await folder(t),saved=await store.create(createRequest(),'learner');
  const path=join(root,'Eget material',saved.name),before=await readFile(path),old={target:saved.target,operationId:randomUUID(),expectedRevision:saved.revision,changes:{properties:{set:{title:'Old unpublished title'}}}};
  store.fault=phase=>{if(phase==='after_prepared')throw Error('Fabricated interruption');};await assert.rejects(store.commit(old,'learner'),{effect:'unknown'});store.fault=undefined;
  const temporary=join(root,'Eget material',`.replacement-${randomUUID()}`);await writeFile(temporary,'Dead unpublished bytes.');
  const result=await store.commit({...old,operationId:randomUUID(),changes:{properties:{set:{title:'Fresh chosen title'}}}},'learner');assert.equal(result.state,'confirmed');
  await assert.rejects(readFile(temporary),{code:'ENOENT'});assert.notDeepEqual(await readFile(path),before);
  const previous=await store.inspect(old.target,old.operationId,'learner');assert.equal(previous.state,'refused');assert.equal(previous.code,'NOT_SAVED');assert.equal(previous.effect,'none');
});
