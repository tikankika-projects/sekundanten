import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { validBlock } from '../vendor/ps-metadata-001/metadata.mjs';
import { logFixture } from './log-fixture.mjs';
import { workspaceReadRef } from '../dist/workspace-read.js';
import { OwnWorkStore } from '../dist/own-work-store.js';
import { OwnWorkError } from '../dist/own-work-document.js';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const request = (name, bytes, mediaType = 'text/plain') => ({ operationId: randomUUID(), under: workspaceReadRef('Osorterat'), name,
  content: bytes.toString('base64'), mediaType });
const json = async path => JSON.parse(await readFile(path, 'utf8'));

test('real imports preserve text and binary bytes and write name-free metadata beside each file', async t => {
  const f = await logFixture(t); const setup = await f.initialise();
  const ids = new Set();
  for (const [name, bytes, mediaType] of [
    ['Fabricated.md', Buffer.from('\uFEFF---\r\nname: Fabricated Person\r\ntitle: Constructed original\r\n---\r\nConstructed e\u0301 passage.\r\n'), 'text/markdown'],
    ['Fabricated.bin', Buffer.from([0, 255, 65, 13, 10, 128]), 'application/octet-stream'],
    ['x.ps.json', Buffer.from('{"fabricated":true}\n'), 'application/json'],
  ]) {
    const req = request(name, bytes, mediaType), saved = await f.call('material_add_sek', req);
    assert.equal(saved.ok, true, JSON.stringify(saved)); assert.equal(saved.receipt.outcome, 'confirmed'); assert.equal(saved.receipt.sidecar, 'saved');
    const file = join(f.root, 'Osorterat', saved.receipt.name), sidecarPath = file + '.ps.json', sidecarBytes = await readFile(sidecarPath), sidecar = JSON.parse(sidecarBytes);
    assert.deepEqual(await readFile(file), bytes); assert.deepEqual(Object.keys(sidecar).sort(), ['file', 'ps']);
    assert.equal(validBlock(sidecar.ps).valid, true, JSON.stringify(validBlock(sidecar.ps)));
    assert.match(sidecar.ps.id, /^[0-9a-f-]{36}$/); assert.equal(ids.has(sidecar.ps.id), false); ids.add(sidecar.ps.id);
    assert.equal(sidecar.ps.origin, 'unknown'); assert.equal(sidecar.ps.actor, 'learner'); assert.equal(sidecar.ps.operation, req.operationId);
    assert.equal(sidecar.ps.created, saved.receipt.at); assert.equal(sidecar.ps.updated, saved.receipt.at);
    assert.deepEqual(sidecar.file, { bytes: bytes.length, sha256: hash(bytes) });
    assert.equal(sidecarBytes.includes(Buffer.from(name)), false); assert.equal(sidecarBytes.includes(Buffer.from('Fabricated Person')), false);
    const record = await json(join(f.root, '_system/own-work/material', req.operationId + '.json'));
    assert.deepEqual(record.plan.sidecar, sidecar);
    assert.deepEqual((await f.call('material_add_sek', req)).receipt, saved.receipt);
    assert.deepEqual((await f.call('operation_lookup_sek', { operationId: req.operationId })).receipt, saved.receipt);
    assert.deepEqual(await readFile(sidecarPath), sidecarBytes);
    const tree = await f.call('workspace_tree_sek', { under: req.under });
    const entry = tree.entries.find(entry => entry.name === saved.receipt.name + '.ps.json');
    assert.equal(entry.kind, 'file'); assert.equal(entry.scan, undefined);
    const read = await f.call('file_read_sek', { ref: entry.ref });
    assert.equal(read.ok, true); assert.equal(read.scan, undefined); assert.deepEqual(JSON.parse(read.content), sidecar);
  }
  await writeFile(join(f.root, 'Eget material/Moved metadata.ps.json'), await readFile(join(f.root, 'Osorterat/x.ps.json.ps.json')));
  const native = await f.call('own_work_list', { workspaceId: setup.workspace.ref });
  assert.deepEqual(native.documents, []);
  const description = await f.describe();
  assert.equal(description.components.find(component => component.kind === 'inbox').folder, 'Osorterat');
});

test('name planning avoids an occupied sidecar name without overwriting either file', async t => {
  const f = await logFixture(t); await f.initialise();
  await writeFile(join(f.root, 'Osorterat/Reserved.txt.ps.json'), 'Fabricated occupied sidecar name.\n');
  const result = await f.call('material_add_sek', request('Reserved.txt', Buffer.from('Constructed file.\n')));
  assert.equal(result.ok, true); assert.equal(result.receipt.name, 'Reserved 2.txt');
  assert.equal(await readFile(join(f.root, 'Osorterat/Reserved.txt.ps.json'), 'utf8'), 'Fabricated occupied sidecar name.\n');
  assert.equal(validBlock((await json(join(f.root, 'Osorterat/Reserved 2.txt.ps.json'))).ps).valid, true);
});

test('sidecar failure keeps the import confirmed and older imports stay without sidecars', async t => {
  const f = await logFixture(t); await f.initialise();
  const original = OwnWorkStore.prototype.materialStorage;
  OwnWorkStore.prototype.materialStorage = function() {
    const storage = original.call(this);
    return { ...storage, write: async (locator, bytes, ...rest) => {
      if (locator.endsWith('.ps.json')) throw Object.assign(Error('Fabricated sidecar failure'), { code: 'EACCES' });
      return storage.write(locator, bytes, ...rest);
    } };
  };
  let saved, req;
  try {
    req = request('Failure.txt', Buffer.from('Constructed saved bytes.\n'));
    saved = await f.call('material_add_sek', req);
  } finally { OwnWorkStore.prototype.materialStorage = original; }
  assert.equal(saved.ok, true); assert.equal(saved.receipt.outcome, 'confirmed'); assert.equal(saved.receipt.sidecar, 'unavailable');
  assert.deepEqual(await readFile(join(f.root, 'Osorterat', saved.receipt.name)), Buffer.from(req.content, 'base64'));
  await assert.rejects(readFile(join(f.root, 'Osorterat', saved.receipt.name + '.ps.json')), { code: 'ENOENT' });
  assert.doesNotMatch(saved.savedText.en, /sidecar|metadata/i);
  const recordPath = join(f.root, '_system/own-work/material', req.operationId + '.json'), old = await json(recordPath);
  delete old.plan.sidecar; delete old.receipt.sidecar; await writeFile(recordPath, JSON.stringify(old));
  assert.deepEqual((await f.call('material_add_sek', req)).receipt, old.receipt);
  assert.deepEqual((await f.call('operation_lookup_sek', { operationId: req.operationId })).receipt, old.receipt);
  const tree = await f.call('workspace_tree_sek', { under: req.under });
  assert.equal(tree.entries.length, 1); assert.equal(tree.entries[0].scan, 'unscanned');
  const read = await f.call('file_read_sek', { ref: old.receipt.ref });
  assert.equal(read.ok, true); assert.deepEqual(Buffer.from(read.content), Buffer.from(req.content, 'base64'));
  assert.deepEqual(await json(recordPath), old);
  await assert.rejects(readFile(join(f.root, 'Osorterat', saved.receipt.name + '.ps.json')), { code: 'ENOENT' });
});

for (const code of ['DRIVE_UNSUPPORTED', 'WORKSPACE_BINDING_CHANGED']) test(`a transient sidecar ${code} cannot confirm the file and retry settles retained bytes`, async t => {
  const f = await logFixture(t); await f.initialise();
  const original = OwnWorkStore.prototype.materialStorage;
  let injected = false;
  OwnWorkStore.prototype.materialStorage = function() {
    const storage = original.call(this);
    return { ...storage, write: async (locator, bytes, ...rest) => {
      if (locator.endsWith('.ps.json') && !injected) { injected = true; throw new OwnWorkError(code); }
      return storage.write(locator, bytes, ...rest);
    } };
  };
  const req = request('Fabricated identity.txt', Buffer.from('Constructed retained original.\n'));
  let result;
  try { result = await f.call('material_add_sek', req); }
  finally { OwnWorkStore.prototype.materialStorage = original; }
  assert.equal(injected, true); assert.equal(result.ok, false, JSON.stringify(result));
  assert.equal(result.code, code === 'DRIVE_UNSUPPORTED' ? code : 'UNKNOWN'); assert.equal(result.effect, 'unknown');
  const recordPath = join(f.root, '_system/own-work/material', req.operationId + '.json'), pending = await json(recordPath);
  assert.equal(pending.receipt, null);
  const path = join(f.root, 'Osorterat', pending.plan.name), bytes = await readFile(path);
  assert.deepEqual(bytes, Buffer.from(req.content, 'base64'));
  assert.equal((await f.call('operation_lookup_sek', { operationId: req.operationId })).code, 'UNKNOWN');
  const settled = await f.call('material_add_sek', req);
  assert.equal(settled.ok, true, JSON.stringify(settled)); assert.equal(settled.receipt.sidecar, 'saved');
  assert.deepEqual(await readFile(path), bytes);
  assert.deepEqual(await json(path + '.ps.json'), pending.plan.sidecar);
  assert.deepEqual((await f.call('operation_lookup_sek', { operationId: req.operationId })).receipt, settled.receipt);
});

test('a different sidecar appearing after preparation is left intact while the file still counts as saved', async t => {
  const f = await logFixture(t); await f.initialise();
  const storage = OwnWorkStore.prototype.materialStorage;
  OwnWorkStore.prototype.materialStorage = function() {
    const result = storage.call(this);
    return { ...result, write: async (locator, bytes, ...rest) => {
      if (locator === 'Osorterat/Collision.txt') await writeFile(join(f.root, locator + '.ps.json'), 'Constructed other sidecar.\n');
      return result.write(locator, bytes, ...rest);
    } };
  };
  try {
    const req = request('Collision.txt', Buffer.from('Constructed chosen file.\n')), result = await f.call('material_add_sek', req);
    assert.equal(result.ok, true); assert.equal(result.receipt.sidecar, 'unavailable');
    assert.equal(await readFile(join(f.root, 'Osorterat/Collision.txt.ps.json'), 'utf8'), 'Constructed other sidecar.\n');
    assert.deepEqual((await f.call('material_add_sek', req)).receipt, result.receipt);
  } finally { OwnWorkStore.prototype.materialStorage = storage; }
});

test('refused imports create neither a file nor a sidecar', async t => {
  const f = await logFixture(t); await f.initialise();
  for (const req of [request('Oversized.bin', Buffer.alloc(1048577), 'application/octet-stream'),
    request('Protected.md', Buffer.from('---\nps: {}\n---\n'), 'text/markdown'),
    request('Unsupported.bin', Buffer.from('Constructed refusal.\n'), 'application/x-fabricated')]) {
    assert.equal((await f.call('material_add_sek', req)).ok, false);
    assert.deepEqual(await readdir(join(f.root, 'Osorterat')), []);
  }
});
