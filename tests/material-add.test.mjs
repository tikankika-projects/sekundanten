import { testTime } from './time.mjs';
import { rows as readRows } from './helpers.mjs';
import { fixtureTemporaryParent } from '../tools/fixture-directory.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { randomUUID, createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { publicationTemporary } from '../dist/publication-temporary.js';
import { test } from 'node:test';
import { workspaceExtension } from '../dist/workspace-contract.js';
import { MaterialAdd, addDigest } from '../dist/material-add.js';
import { heldFolderUnavailable } from '../dist/person-texts.js';
import { operationLookup } from '../dist/operation-lookup.js';
import { OwnDocument, ownWorkFrontmatter } from '../dist/own-work-document.js';
import { OwnWorkStore } from '../dist/own-work-store.js';
import { WorkspaceInit } from '../dist/init-workspace.js';
import { WorkspaceRead, workspaceReadRef } from '../dist/workspace-read.js';
const under = workspaceReadRef('Eget material');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const request = extra => ({ operationId: randomUUID(), under, name: 'Example.txt', content: 'RXhhbXBsZQo=', mediaType: 'text/plain', ...extra });
async function fixture(t) {
  const parent = await realpath(await mkdtemp(join(await fixtureTemporaryParent(), 'sek-add-')));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const root = join(parent, 'study');
  const init = await WorkspaceInit.configure(process.cwd(), parent, 'test', { stateDir: join(parent, 'state') });
  const asked = await init.run({ location: root });
  const reply = await init.run({ location: root, confirm: asked.confirmation.token });
  assert.equal(reply.ok, true);
  const store = await OwnWorkStore.connectFolder(root, 'Eget material', reply.workspace.ref);
  const binding = async () => ({ path: root, ref: reply.workspace.ref });
  const reads = new WorkspaceRead('read', binding, { hashLimit: 1 });
  const options = { instance: 'first', workspace: reply.workspace.ref, under, store: async () => store, reads };
  return { root, store, options, add: new MaterialAdd(options) };
}
for (const replacement of ['copy', 'symlink', 'missing']) {
  test(`family lookup cannot deny a saved creation behind a ${replacement} own folder`, async t => {
    const f = await fixture(t), creation = { operationId: randomUUID(), title: 'Saved note', text: 'Fabricated private text.' };
    await f.store.create(creation, 'learner');
    const own = join(f.root, 'Eget material'), moved = join(f.root, 'Moved');
    await fs.promises.rename(own, moved);
    if (replacement === 'copy') await fs.promises.cp(moved, own, { recursive: true });
    if (replacement === 'symlink') await fs.promises.symlink(moved, own, process.platform === 'win32' ? 'junction' : 'dir');
    const before = await readFile(join(f.root, '_system/own-work/created', `${creation.operationId}.json`));
    for (const provider of [async () => f.store, () => OwnWorkStore.connectFolder(f.root, 'Eget material', f.options.workspace)]) for (const imports of [f.add, undefined]) {
      const reply = await operationLookup({ operationId: creation.operationId }, 'fabricated', provider, imports);
      if (reply.ok) assert.equal(reply.state, 'confirmed');
      else {
        assert.equal(reply.effect, 'unknown'); assert.equal(reply.code, 'UNKNOWN');
        assert.deepEqual(reply.actions[0].args, { operationId: creation.operationId });
      }
      assert.equal(JSON.stringify(reply).includes(creation.text), false);
    }
    assert.deepEqual(await readFile(join(f.root, '_system/own-work/created', `${creation.operationId}.json`)), before);
  });
}

test('family lookup keeps an import-owned failure and cannot use it to deny an unrelated id', async t => {
  const f = await fixture(t), req = request();
  assert.equal((await f.add.add(req)).ok, true);
  const own = join(f.root, 'Eget material'), moved = join(f.root, 'Moved');
  await fs.promises.rename(own, moved); await fs.promises.cp(moved, own, { recursive: true });
  const imported = await f.add.lookup({ operationId: req.operationId });
  assert.equal(imported.code, 'UNAVAILABLE'); assert.equal(imported.effect, 'none');
  assert.deepEqual(await operationLookup({ operationId: req.operationId }, 'fabricated', async () => f.store, f.add), imported);
  const unknown = await operationLookup({ operationId: randomUUID() }, 'fabricated', async () => f.store, f.add);
  assert.equal(unknown.code, 'UNKNOWN'); assert.equal(unknown.effect, 'unknown');
});

test('family lookup keeps proven import-owned absence but cannot deny a save from a callerless tombstone', async t => {
  const f = await fixture(t), req = request();
  const saved = await f.add.add(req);
  await rm(join(f.root, 'Eget material', saved.receipt.name));
  const imported = await f.add.lookup({ operationId: req.operationId });
  assert.equal(imported.code, 'NOT_FOUND'); assert.equal(imported.effect, 'none');
  const unavailableCreations = () => OwnWorkStore.connectFolder(f.root, 'Missing own folder', f.options.workspace);
  assert.deepEqual(await operationLookup({ operationId: req.operationId }, 'fabricated', unavailableCreations, f.add), imported);
  assert.equal((await f.add.add(req)).code, 'NOT_FOUND');
  const tombstone = await f.add.lookup({ operationId: req.operationId });
  assert.equal(tombstone.code, 'NOT_FOUND');
  const recordPath = join(f.root, '_system/own-work/material', `${req.operationId}.json`), before = await readFile(recordPath);
  const retired = await operationLookup({ operationId: req.operationId }, 'fabricated', unavailableCreations, f.add);
  assert.equal(retired.code, 'UNKNOWN'); assert.equal(retired.effect, 'unknown');
  const unseenId = randomUUID(), unseen = await operationLookup({ operationId: unseenId }, 'fabricated', unavailableCreations, f.add);
  assert.deepEqual(retired, JSON.parse(JSON.stringify(unseen).replaceAll(unseenId, req.operationId)));
  assert.deepEqual(await readFile(recordPath), before);
});
test('add and lookup envelopes use the running workspace extension', async t => {
  const f = await fixture(t), req = request();
  for (const reply of [await f.add.add({}), await f.add.lookup({ operationId: randomUUID() }),
    await f.add.add(req), await f.add.lookup({ operationId: req.operationId })])
    assert.equal(reply.contractVersion, workspaceExtension);
});
test('add digest matches all three fixed source vectors and binds extensions', () => {
  const base = request({ under: 'folder:fixture', source: { kind: 'own' } });
  assert.equal(addDigest(base), '32f114384979a75e83ed28cfb3382dc0eb41218e10646f8abda2b3ce2e24f7a6');
  delete base.source;
  assert.equal(addDigest(base), '3a5d3cb6519420f9d62251fd66230791bf238fcb89abe02bb15cf9c70ec2a9a4');
  base.source = { kind: 'excerpt' };
  assert.equal(addDigest(base), '543df1e32ea196d7b2e72c08612e4cfc9799c805784aa6c3d1e5ef420c6a83b5');
  assert.notEqual(addDigest({ ...base, 'x-fixture': 'a' }), addDigest({ ...base, 'x-fixture': 'b' }));
});
test('unchanged bytes, derived names and unscanned receipts survive replay, restart and lookup', async t => {
  const f = await fixture(t), req = request({ source: { kind: 'excerpt', note: 'Private fabricated note' } });
  const saved = await f.add.add(req);
  assert.equal(saved.ok, true);
  assert.equal(saved.receipt.scan, 'unscanned');
  assert.deepEqual(saved.receipt.changes, { mediaType: 'text/plain' });
  assert.equal(saved.message, 'Grindvakten är inte igång. Filer genomsöks inte efter personuppgifter innan de läggs in.');
  assert.equal(Object.hasOwn(saved, 'personTexts'), false);
  assert.equal(Object.hasOwn(JSON.parse(await readFile(join(f.root, '_system/own-work/material', `${req.operationId}.json`), 'utf8')), 'runProfile'), false);
  assert.equal(saved.receipt.beforeRevision, null);
  assert.equal(saved.receipt.revision, hash(Buffer.from('Example\n')));
  const read = await f.options.reads.read({ ref: saved.receipt.ref });
  assert.equal(read.content, 'Example\n'); assert.equal(read.sha256, null);
  const second = await f.add.add(request());
  assert.notEqual(second.receipt.name, saved.receipt.name);
  const restarted = new MaterialAdd({ ...f.options, instance: 'second' });
  assert.deepEqual((await restarted.add(req)).receipt, saved.receipt);
  assert.equal((await restarted.add(req)).instance, 'second');
  assert.deepEqual((await restarted.lookup({ operationId: req.operationId })).receipt, saved.receipt);
  assert.equal((await restarted.add({ ...req, content: '' })).code, 'OPERATION_MISMATCH');
  assert.equal((await restarted.lookup({ operationId: randomUUID() })).code, 'NOT_FOUND');
  const records = await readdir(join(f.root, '_system/own-work/material'));
  for (const name of records) {
    const text = await readFile(join(f.root, '_system/own-work/material', name), 'utf8');
    assert.equal(text.includes('Private fabricated note'), false);
    assert.equal(text.includes('RXhhbXBsZQo='), false);
  }
});
test('historical confirmed receipts replay and look up verbatim without backfilling stored type', async t => {
  const f = await fixture(t), req = request();
  await f.add.add(req);
  const path = join(f.root, '_system/own-work/material', `${req.operationId}.json`);
  const record = JSON.parse(await readFile(path));
  delete record.confirmationVersion;
  delete record.digestVersion;
  delete record.receipt.changes;
  const before = JSON.stringify(record);
  await writeFile(path, before);
  const restarted = new MaterialAdd({ ...f.options, instance: 'restarted' });
  for (const add of [f.add, restarted]) {
    assert.deepEqual((await add.add(req)).receipt, record.receipt);
    assert.deepEqual((await add.lookup({ operationId: req.operationId })).receipt, record.receipt);
  }
  assert.equal(await readFile(path, 'utf8'), before);
});

for (const pending of [false, true]) test(`pre-encoding-upgrade base64 records replay with their original digest: pending ${pending}`, async t => {
  const f = await fixture(t), req = request({ encoding: 'base64', 'x-fixture': true,
    source: { kind: 'excerpt', note: 'Fabricated source note' } });
  const first = pending ? new MaterialAdd({ ...f.options, fault: phase => { if (phase === 'published') throw Error('Fabricated interruption'); } }) : f.add;
  await first.add(req);
  const path = join(f.root, '_system/own-work/material', `${req.operationId}.json`);
  const record = JSON.parse(await readFile(path));
  // The earlier digest treated explicit encoding as an ignored extension member.
  const preimage = '{"changes":{"mediaType":"text/plain","sha256":"' + hash(Buffer.from(req.content, 'base64')) +
    '","source":{"kind":"excerpt","note":"Fabricated source note"}},"expectedRevision":null,"extensions":{"encoding":"base64","x-fixture":true},' +
    '"target":{"add":{"name":"Example.txt","under":' + JSON.stringify(under) + '}}}';
  record.requestDigest = hash(preimage);
  delete record.confirmationVersion; delete record.digestVersion;
  if (record.receipt) { record.receipt.requestDigest = record.requestDigest; delete record.receipt.changes; }
  const before = JSON.stringify(record); await writeFile(path, before);
  const restarted = new MaterialAdd({ ...f.options, instance: 'restarted' });
  const saved = await restarted.add(req);
  assert.equal(saved.receipt?.outcome, 'confirmed');
  assert.equal(saved.receipt.requestDigest, record.requestDigest);
  if (pending) assert.deepEqual(saved.receipt.changes, { mediaType: 'text/plain' });
  else { assert.deepEqual(saved.receipt, record.receipt); assert.equal(await readFile(path, 'utf8'), before); }
  for (const service of [restarted, new MaterialAdd(f.options)]) {
    assert.deepEqual((await service.add(req)).receipt, saved.receipt);
    assert.deepEqual((await service.lookup({ operationId: req.operationId })).receipt, saved.receipt);
    for (const change of [{ content: '' }, { mediaType: 'text/markdown' }, { 'x-fixture': false },
      { source: { kind: 'excerpt', note: 'Changed fabricated note' } }])
      assert.equal((await service.add({ ...req, ...change })).code, 'OPERATION_MISMATCH');
  }
  const versioned = JSON.parse(await readFile(path)); versioned.digestVersion = 1;
  await writeFile(path, JSON.stringify(versioned));
  assert.equal((await restarted.add(req)).code, 'OPERATION_MISMATCH', 'New digest records never use the legacy match');
});

test('stored-type confirmation provenance rejects damaged receipts without changing the record', async t => {
  const f = await fixture(t), req = request();
  await f.add.add(req);
  const path = join(f.root, '_system/own-work/material', `${req.operationId}.json`);
  const original = JSON.parse(await readFile(path));
  for (const damage of [
    record => { delete record.receipt.changes; },
    record => { record.receipt.changes = null; },
    record => { record.receipt.changes.note = 'Fabricated note'; },
    record => { record.receipt.changes.mediaType = 'Text/Plain'; },
    record => { record.receipt.changes.mediaType = 'text/plain; charset=utf-8'; },
    record => { record.receipt.changes.mediaType = 'text/markdown'; },
    record => { delete record.confirmationVersion; },
    record => { record.confirmationVersion = 2; },
    record => { record.receipt.outcome = 'refused'; },
    record => { record.receipt.outcome = 'unknown'; },
    record => { record.receipt = null; },
  ]) {
    const record = structuredClone(original); damage(record);
    const before = JSON.stringify(record); await writeFile(path, before);
    assert.equal((await f.add.lookup({ operationId: req.operationId })).code, 'UNREADABLE_OPERATION');
    assert.equal(await readFile(path, 'utf8'), before);
  }
});

test('validation is pre-record; an absent gate permits format checks; admission and protected structure fail closed', async t => {
  const f = await fixture(t), production = new MaterialAdd({ ...f.options });
  const req = request({ mediaType: 'application/x-fabricated' });
  const refused = await production.add(req);
  assert.equal(refused.code, 'UNSUPPORTED_FORMAT');
  assert.equal(Object.hasOwn(refused.receipt, 'changes'), false);
  assert.deepEqual((await production.lookup({ operationId: req.operationId })).receipt, refused.receipt);
  assert.equal((await f.add.add(request({ mediaType: 'application/x-fabricated' }))).code, 'UNSUPPORTED_FORMAT');
  for (const invalid of [{ source: {} }, { source: { kind: 'OWN' } }, { source: { kind: 'own', note: 1 } }, { content: '***' }, { name: '_private.txt' }, { operationId: 'INVALID' }]) {
    const req = request(invalid);
    const reply = await f.add.add(req);
    assert.equal(reply.code, 'INVALID_INPUT');
    assert.equal(reply.message, 'Begäran gick inte att läsa. Inget har ändrats.');
    if (req.operationId !== 'INVALID') assert.equal((await f.add.lookup({ operationId: req.operationId })).code, 'NOT_FOUND');
  }
  assert.equal((await f.add.add(request({ under: 'invented' }))).code, 'NOT_FOUND');
  const protectedReply = await f.add.add(request({ name: 'Managed.md', mediaType: 'text/markdown', content: Buffer.from('---\nsek: {}\n---\n<!-- sek:block:hostile -->').toString('base64') }));
  assert.equal(protectedReply.code, 'NOT_WRITABLE');
  assert.deepEqual(protectedReply.reason, { code: 'PROTECTED_KEY', detail: { key: 'sek' } });
  assert.equal((await f.add.add(request({ content: Buffer.alloc(1048577).toString('base64') }))).code, 'TOO_LARGE');
});
test('pending evidence stays unknown; replay confirms only matching published bytes without storing content', async t => {
  const f = await fixture(t), req = request();
  const interrupted = new MaterialAdd({ ...f.options, fault: phase => { if (phase === 'prepared') throw Error('interrupt'); } });
  assert.equal((await interrupted.add(req)).code, 'UNKNOWN');
  assert.equal((await f.add.lookup({ operationId: req.operationId })).code, 'UNKNOWN');
  const initial = JSON.parse(await readFile(join(f.root, '_system/own-work/material', `${req.operationId}.json`), 'utf8'));
  await writeFile(join(f.root, 'Eget material', initial.plan.name), Buffer.from(req.content, 'base64'));
  const settled = await f.add.add(req); assert.equal(settled.ok, true);
  assert.deepEqual(settled.receipt.changes, { mediaType: 'text/plain' });
  assert.equal(JSON.parse(await readFile(join(f.root, '_system/own-work/material', `${req.operationId}.json`))).confirmationVersion, 1);
  const driftReq = request();
  assert.equal((await interrupted.add(driftReq)).code, 'UNKNOWN');
  const recordPath = join(f.root, '_system/own-work/material', `${driftReq.operationId}.json`);
  const record = JSON.parse(await readFile(recordPath, 'utf8'));
  await writeFile(join(f.root, 'Eget material', record.plan.name), 'Other fabricated bytes');
  const drift = await f.add.add(driftReq);
  assert.equal(Object.hasOwn(drift.receipt, 'changes'), false);
  assert.equal(drift.code, 'OPERATION_DRIFT'); assert.equal(drift.effect, 'unknown');
  const retained = JSON.parse(await readFile(recordPath));
  assert.deepEqual(retained.plan, record.plan); assert.equal(retained.receipt.outcome, 'unknown');
  assert.equal(retained.receipt.reason.code, 'INCOMPLETE_PUBLICATION');
  assert.match(drift.personTexts.en, /may be incomplete/);
  assert.deepEqual(await f.add.add(driftReq), drift);
  const looked = await f.add.lookup({ operationId: driftReq.operationId });
  assert.equal(looked.code, 'OPERATION_DRIFT'); assert.deepEqual(looked.personTexts, drift.personTexts);
  assert.equal(await readFile(join(f.root, 'Eget material', record.plan.name), 'utf8'), 'Other fabricated bytes');
});

test('protected quoted keys, pending exclusion, authority, expiry and corrupt records fail safely', async t => {
  const f = await fixture(t);
  const quoted = request({ name: 'Quoted.md', mediaType: 'text/markdown', content: Buffer.from('---\n"sek": {format: 1}\n---\n').toString('base64') });
  assert.equal((await f.add.add(quoted)).code, 'NOT_WRITABLE');
  const req = request();
  const interrupted = new MaterialAdd({ ...f.options, fault: () => { throw Error('interrupt'); } });
  assert.equal((await interrupted.add(req)).code, 'UNKNOWN');
  const blocked = await f.add.add(request());
  assert.equal(blocked.code, 'BUSY'); assert.equal(blocked.blockingOperationId, req.operationId);
  const other = new MaterialAdd({ ...f.options, authority: 'other' });
  assert.equal((await other.lookup({ operationId: req.operationId })).code, 'NOT_FOUND');
  assert.equal((await other.add(req)).code, 'NOT_FOUND');
  const pendingRecord = JSON.parse(await readFile(join(f.root, '_system/own-work/material', `${req.operationId}.json`), 'utf8'));
  await writeFile(join(f.root, 'Eget material', pendingRecord.plan.name), Buffer.from(req.content, 'base64'));
  const settled = await f.add.add(req); assert.equal(settled.ok, true);
  const expired = new MaterialAdd({ ...f.options, now: () => Date.now() + 8 * 86400000 });
  assert.equal((await expired.add(req)).code, 'OPERATION_EXPIRED');
  assert.equal((await expired.lookup({ operationId: req.operationId })).code, 'OPERATION_EXPIRED');
  const recordPath = join(f.root, '_system/own-work/material', `${req.operationId}.json`);
  const record = JSON.parse(await readFile(recordPath, 'utf8'));
  record.receipt.extra = 'Corrupt receipt';
  await writeFile(recordPath, JSON.stringify(record));
  assert.equal((await f.add.lookup({ operationId: req.operationId })).code, 'UNREADABLE_OPERATION');
});
test('JCS orders integer-looking extension keys lexically', () => {
  const req = request({ under: 'folder:fixture', source: { kind: 'own' }, '2': 'b', '10': 'a' });
  const preimage = '{"changes":{"mediaType":"text/plain","sha256":"' + hash(Buffer.from('Example\n')) + '","source":{"kind":"own","note":null}},"expectedRevision":null,"extensions":{"10":"a","2":"b"},"target":{"add":{"name":"Example.txt","under":"folder:fixture"}}}';
  assert.equal(addDigest(req), hash(preimage));
});

test('expired pending ids retain reserved names and settlement receives a full retention period', async t => {
  const f = await fixture(t);
  let now = Date.now();
  const interrupted = new MaterialAdd({ ...f.options, now: () => now, fault: () => { throw Error('interrupt'); } });
  const req = request();
  assert.equal((await interrupted.add(req)).code, 'UNKNOWN');
  now += 8 * 86400000;
  const later = new MaterialAdd({ ...f.options, now: () => now });
  assert.equal((await later.add(req)).code, 'OPERATION_EXPIRED');
  const fresh = await later.add(request());
  assert.equal(fresh.ok, true); assert.equal(fresh.receipt.name, 'Example 2.txt');
  const pending = request();
  assert.equal((await interrupted.add(pending)).code, 'UNKNOWN');
  const evidence = JSON.parse(await readFile(join(f.root, '_system/own-work/material', `${pending.operationId}.json`)));
  await writeFile(join(f.root, 'Eget material', evidence.plan.name), Buffer.from(pending.content, 'base64'));
  now += 6 * 86400000;
  const settled = await later.add(pending);
  assert.equal(settled.ok, true);
  now += 2 * 86400000;
  assert.equal((await later.lookup({ operationId: pending.operationId })).ok, true);
  now += 6 * 86400000;
  assert.equal((await later.lookup({ operationId: pending.operationId })).code, 'OPERATION_EXPIRED');
});
test('interruption after publication replays the same bytes without a second file', async t => {
  const f = await fixture(t), req = request();
  const interrupted = new MaterialAdd({ ...f.options, fault: phase => { if (phase === 'published') throw Error('interrupt'); } });
  assert.equal((await interrupted.add(req)).code, 'UNKNOWN');
  assert.equal((await f.add.lookup({ operationId: req.operationId })).code, 'UNKNOWN');
  assert.deepEqual(await readdir(join(f.root, 'Eget material')), ['Example.txt', 'Example.txt.ps.json']);
  const settled = await f.add.add(req);
  assert.equal(settled.ok, true);
  assert.deepEqual(await readdir(join(f.root, 'Eget material')), ['Example.txt', 'Example.txt.ps.json']);
});

test('exhausted storage before reservation is unavailable without evidence and the same id can try later', async t => {
  const f = await fixture(t), req = request();
  const original = fs.promises.open;
  fs.promises.open = async function(path, ...args) {
    if (process.platform === 'win32' && publicationTemporary(basename(String(path)), req.operationId + '.json')) throw Object.assign(Error('Storage full'), { code: 'ENOSPC' });
    if (String(path).includes(req.operationId + '.json.pending-')) throw Object.assign(Error('Storage full'), { code: 'ENOSPC' });
    return original.call(this, path, ...args);
  };
  syncBuiltinESMExports();
  let refused;
  try { refused = await f.add.add(req); }
  finally { fs.promises.open = original; syncBuiltinESMExports(); }
  assert.equal(refused.code, 'UNAVAILABLE'); assert.equal(refused.effect, 'none');
  assert.equal(refused.reason.code, 'JOURNAL_CAPACITY');
  assert.equal((await f.add.lookup({ operationId: req.operationId })).code, 'NOT_FOUND');
  assert.equal((await f.add.add(req)).ok, true);
});

test('native parser boundaries cannot introduce protected identities or hide a writable document', async t => {
  const f = await fixture(t), id = randomUUID();
  const metadata = { ps: { id, origin: 'unknown', actor: 'learner', operation: id, updated: '2026-11-05T00:00:00.000Z', created: '2026-11-05T00:00:00.000Z', metadata: 1, writer: 'sekundanten 0.0.11', normalisation: 'none' }, parts: [] };
  await writeFile(join(f.root, 'Eget material/Original.md'), `---\n{title: Original, retained: Neighbour, ps: ${JSON.stringify(metadata.ps)}, parts: []}\n---\nBody\n`);
  const workspaceId = (await f.store.describe('learner')).workspaceId;
  const before = await f.store.list(workspaceId, 'learner');
  assert.equal(before.documents.length, 1);
  const variants = [
    `---\n"ps": ${JSON.stringify(metadata.ps)}\nparts: []\n---\rBody`,
    `---\r\n'ps': ${JSON.stringify(metadata.ps)}\r\nparts: []\r\n---\r\nBody`,
    `---\n{ps: ${JSON.stringify(metadata.ps)}, parts: []}\n---`,
    `---\n"sek": {}\r---\rBody`,
    `---\nsek: {}\n---`,
    '<!-- sek:block:untrusted -->',
  ];
  for (const text of variants.slice(0, 3)) {
    assert.equal(new OwnDocument(Buffer.from(text)).metadata.id, id);
    assert.equal(ownWorkFrontmatter(text).yaml.has('ps'), true);
  }
  const replies = [];
  for (const text of variants) replies.push(await f.add.add(request({ name: 'Imported.md', mediaType: 'text/markdown', content: Buffer.from(text).toString('base64') })));
  assert.deepEqual(replies.map(reply => reply.code), variants.map(() => 'NOT_WRITABLE'));
  for (const [index, reply] of replies.entries()) assert.deepEqual(reply.reason, { code: 'PROTECTED_KEY', detail: { key: index < 3 ? 'ps' : 'sek' } });
  const after = await f.store.list(workspaceId, 'learner');
  assert.deepEqual(after.documents, before.documents);
  const original = await readFile(join(f.root, 'Eget material/Original.md'));
  await assert.rejects(f.store.commit({ target: before.documents[0].target, expectedRevision: before.documents[0].revision,
    operationId: randomUUID(), changes: { properties: { unset: ['title'] } } }, 'learner'), { code: 'AMBIGUOUS_PATCH', effect: 'none' });
  assert.deepEqual(await readFile(join(f.root, 'Eget material/Original.md')), original);
  const saved = await f.store.commit({ target: before.documents[0].target, expectedRevision: before.documents[0].revision,
    operationId: randomUUID(), changes: { properties: { set: { title: 'Still writable' } } } }, 'learner');
  assert.equal(saved.state, 'confirmed');
  const edited = new OwnDocument(await readFile(join(f.root, 'Eget material/Original.md')));
  assert.equal(edited.properties.retained, 'Neighbour');
  assert.equal(edited.properties.title, 'Still writable');
});

test('legacy pending evidence settles without a profile match and preserves its provenance', async t => {
  const f = await fixture(t), req = request();
  const interrupted = new MaterialAdd({ ...f.options, fault: phase => { if (phase === 'prepared') throw Error('interrupt'); } });
  assert.equal((await interrupted.add(req)).code, 'UNKNOWN');
  const recordPath = join(f.root, '_system/own-work/material', `${req.operationId}.json`);
  const record = JSON.parse(await readFile(recordPath, 'utf8'));
  delete record.plan.sidecar; // This fixture represents a pending import made before sidecars.
  delete record.plan.mediaType;
  record.runProfile = { mode: 'developer', gate: 'bypassed', dataClass: 'fabricated' };
  await writeFile(recordPath, JSON.stringify(record));
  await writeFile(join(f.root, 'Eget material', record.plan.name), Buffer.from(req.content, 'base64'));
  const restarted = new MaterialAdd({ ...f.options, instance: 'restarted' });
  const settled = await restarted.add(req);
  assert.equal(settled.ok, true);
  assert.deepEqual(settled.receipt.changes, { mediaType: 'text/plain' });
  assert.equal(settled.receipt.scan, 'unscanned');
  assert.deepEqual((await f.add.add(req)).receipt, settled.receipt);
  assert.deepEqual((await restarted.lookup({ operationId: req.operationId })).receipt, settled.receipt);
  assert.deepEqual(JSON.parse(await readFile(recordPath, 'utf8')).runProfile, record.runProfile);
  assert.deepEqual(await readdir(join(f.root, 'Eget material')), ['Example.txt']);
});

test('every read-reserved name is refused before an import can become inaccessible', async t => {
  const f = await fixture(t);
  for (const name of ['.sekundanten.json', '.sekundanten-workspace.json', '.init-workspace-reservation.json', '_system', '.journal', '.DS_Store', 'Thumbs.db', 'desktop.ini']) {
    const reply = await f.add.add(request({ name }));
    assert.equal(reply.code, /^[._]/.test(name) ? 'INVALID_INPUT' : 'NOT_ADMITTED', name);
  }
  assert.deepEqual(await readdir(join(f.root, 'Eget material')), []);
});

test('scan markings survive pending publication, content edits and receipt expiry without trusting file claims', async t => {
  const f = await fixture(t), req = request();
  const interrupted = new MaterialAdd({ ...f.options, fault: phase => { if (phase === 'published') throw Error('interrupt'); } });
  assert.equal((await interrupted.add(req)).code, 'UNKNOWN');
  const record = JSON.parse(await readFile(join(f.root, '_system/own-work/material', `${req.operationId}.json`), 'utf8'));
  const reads = new WorkspaceRead('restarted', async () => ({ path: f.root, ref: f.options.workspace }));
  assert.equal((await reads.read({ ref: record.plan.ref })).scan, 'unscanned');
  await f.add.add(req);
  const expired = new MaterialAdd({ ...f.options, now: () => Date.now() + 8 * 86400000 });
  assert.equal((await expired.lookup({ operationId: req.operationId })).code, 'OPERATION_EXPIRED');
  await writeFile(join(f.root, 'Eget material', record.plan.name), 'Changed fabricated text');
  await writeFile(join(f.root, 'Eget material/Claim.txt'), '{"scan":"unscanned"}');
  assert.equal((await reads.read({ ref: record.plan.ref })).scan, 'unscanned');
  assert.equal((await reads.read({ ref: workspaceReadRef('Eget material/Claim.txt') })).scan, undefined);
  const tree = await reads.tree({ under });
  assert.equal(tree.entries.find(entry => entry.ref === record.plan.ref).scan, 'unscanned');
  assert.equal(tree.entries.find(entry => entry.name === 'Claim.txt').scan, undefined);
});

test('accepted media types protect unsafe extensions and conflicting or opaque files remain inert', async t => {
  const f = await fixture(t);
  for (const [mediaType, name, expected = name] of [
    ['application/octet-stream', 'Payload.html'], ['application/octet-stream', 'Payload.js', 'Payload.js.bin'],
    ['text/plain', 'Payload.js', 'Payload.js.txt'], ['text/markdown', 'Payload.html'],
    ['text/html', 'Payload.txt'], ['image/svg+xml', 'Payload.txt'],
    ['application/octet-stream', 'Åäö – bild!'], ['text/plain', 'Åäö, anteckning!'],
  ]) {
    const reply = await f.add.add(request({ mediaType, name }));
    assert.equal(reply.ok, true, JSON.stringify(reply));
    assert.ok(reply.receipt.name === expected || reply.receipt.name === 'Payload 2' + expected.slice(expected.indexOf('.')));
    const reads = new WorkspaceRead('restart', async () => ({ path: f.root, ref: f.options.workspace }));
    const read = await reads.read({ ref: reply.receipt.ref, range: { offset: 0, length: 8 } });
    const plainText = mediaType === 'text/plain' || mediaType === 'text/html' && name === 'Payload.txt';
    assert.equal(read.mediaType, plainText ? 'text/plain' : 'application/octet-stream');
    assert.equal(read.disposition, plainText ? undefined : 'attachment');
    assert.equal(read.inert, plainText ? undefined : true);
    assert.equal(read.encoding, plainText ? 'utf-8' : 'base64');
    assert.equal(plainText ? read.content : Buffer.from(read.content, 'base64').toString(), 'Example\n');
    assert.equal(await readFile(join(f.root, 'Eget material', reply.receipt.name), 'utf8'), 'Example\n');
  }
});

test('unsupported format offers an unchanged file without technical instructions', async t => {
  const f = await fixture(t);
  const reply = await f.add.add(request({ mediaType: 'application/x-fabricated' }));
  assert.equal(reply.code, 'UNSUPPORTED_FORMAT');
  assert.equal(reply.message, reply.personTexts.sv);
  assert.deepEqual(reply.personTexts, {
    sv: 'Den här filen sparades inte. Text (vanlig text, Markdown, CSV, TSV, HTML, JSON, XML och YAML), PDF och bilder (PNG, JPEG, GIF och SVG) stöds. Filen kan i stället sparas oförändrad utan att tolkas, om du vill.',
    en: 'This file was not saved. Text (plain text, Markdown, CSV, TSV, HTML, JSON, XML and YAML), PDF and images (PNG, JPEG, GIF and SVG) are accepted. The file can instead be saved unchanged without being interpreted, if you want to.',
  });
  for (const text of Object.values(reply.personTexts)) assert.doesNotMatch(text, /application\/|MIME|operationId/);
});

for (const authority of ['local:learner:ai', 'other']) test(`an unresolved import holds new imports for at most seven days (${authority})`, async t => {
  const f = await fixture(t), req = request();
  let now = Date.now();
  const options = { ...f.options, now: () => now };
  const interrupted = new MaterialAdd({ ...options, fault: phase => { if (phase === 'prepared') throw Error('Fabricated interruption'); } });
  assert.equal((await interrupted.add(req)).code, 'UNKNOWN');
  const add = new MaterialAdd({ ...options, authority });
  const next = request({ name: 'Another name.txt' });
  for (const attempt of [next, request({ name: 'A new name.txt' })]) {
    const reply = await add.add(attempt);
    assert.equal(reply.code, 'BUSY'); assert.equal(reply.reason.code, 'UNRESOLVED_OPERATION'); assert.equal(reply.effect, 'none');
    assert.deepEqual(reply.personTexts, {
      sv: 'En annan import är inte klar. Ingen fil har sparats i det här steget. Nya importer väntar tills den är klar, i högst sju dagar.',
      en: 'Another import is unresolved. No file has been saved in this step. New imports are held until it clears, for at most seven days.',
    });
    assert.equal(reply.message, reply.personTexts.sv);
    assert.equal(reply.blockingOperationId, authority === 'local:learner:ai' ? req.operationId : undefined);
    for (const text of Object.values(reply.personTexts)) assert.doesNotMatch(text, /nytt namn|new name|\?/);
  }
  assert.deepEqual(await readdir(join(f.root, 'Eget material')), []);
  now += 7 * 86400000;
  assert.equal((await add.add(next)).code, 'BUSY');
  now++;
  assert.equal((await add.add(next)).ok, true);
});


test('oversized encoded input is rejected before any base64 decoding or journal creation', { concurrency: false }, async t => {
  const f = await fixture(t), content = Buffer.alloc(1048580).toString('base64');
  const original = Buffer.from;
  let decoded = false;
  Buffer.from = function(value, encoding, ...rest) {
    if (value === content && encoding === 'base64') decoded = true;
    return original(value, encoding, ...rest);
  };
  let reply;
  try { reply = await f.add.add(request({ content })); }
  finally { Buffer.from = original; }
  assert.equal(reply.code, 'TOO_LARGE');
  assert.equal(decoded, false);
  await assert.rejects(readdir(join(f.root, '_system/own-work/material')), { code: 'ENOENT' });
});

for (const linuxOrder of [false, true]) for (const phase of ['publication', 'journal']) {
  test(`ancestor swap at ${phase} cannot redirect bytes outside the workspace${linuxOrder ? ' (Linux order)' : ''}`, { concurrency: false, skip: process.platform === 'win32' }, async t => {
    const f = await fixture(t), outside = join(f.root, '..', 'outside');
    fs.mkdirSync(outside);
    const directory = join(f.root, phase === 'publication' ? 'Eget material' : '_system/own-work/material');
    const moved = directory + '-held';
    const originalOpen = fs.promises.open, originalRename = fs.promises.rename;
    const platform = Object.getOwnPropertyDescriptor(process, 'platform'), directories = new Map();
    let swapped = false;
    const swap = () => {
      if (swapped) return;
      fs.renameSync(directory, moved);
      fs.symlinkSync(outside, directory);
      swapped = true;
    };
    fs.promises.open = async function(path, flags, ...rest) {
      // Model Linux's descriptor-relative directory lookup on a macOS host.
      const relative = /^\/proc\/self\/fd\/(\d+)\/(.+)$/.exec(String(path));
      const parent = relative ? directories.get(Number(relative[1])) : undefined;
      if ((String(path).startsWith(directory + '/') || parent === directory) && (flags & fs.constants.O_EXCL)) swap();
      const selected = parent && linuxOrder && platform.value !== 'linux'
        ? join(parent === directory && swapped ? moved : parent, relative[2]) : path;
      const handle = await originalOpen.call(this, selected, flags, ...rest);
      if (flags & fs.constants.O_DIRECTORY) directories.set(handle.fd, String(path));
      return handle;
    };
    fs.promises.rename = (from, to) => {
      const mapped = pathname => {
        const relative = /^\/proc\/self\/fd\/(\d+)\/(.+)$/.exec(String(pathname));
        const parent = relative && directories.get(Number(relative[1]));
        return parent && linuxOrder && platform.value !== 'linux'
          ? join(parent === directory && swapped ? moved : parent, relative[2]) : pathname;
      };
      return originalRename(mapped(from), mapped(to));
    };
    syncBuiltinESMExports();
    let reply;
    try {
      if (linuxOrder) Object.defineProperty(process, 'platform', { ...platform, value: 'linux' });
      reply = await f.add.add(request());
    }
    finally {
      Object.defineProperty(process, 'platform', platform);
      fs.promises.open = originalOpen; fs.promises.rename = originalRename;
      syncBuiltinESMExports();
    }
    assert.equal(swapped, true);
    assert.equal(reply.ok, false);
    const names = fs.readdirSync(outside);
    assert.equal(names.some(name => name.endsWith('.txt') || name.endsWith('.json')), false, JSON.stringify(names));
  });
}

test('replacement of the bound own-material directory is refused by identity', async t => {
  const f = await fixture(t);
  const interrupted = new MaterialAdd({ ...f.options, fault: phase => {
    if (phase !== 'prepared') return;
    fs.renameSync(join(f.root, 'Eget material'), join(f.root, 'Original material'));
    fs.mkdirSync(join(f.root, 'Eget material'));
  } });
  assert.equal((await interrupted.add(request())).code, 'UNKNOWN');
  assert.deepEqual(await readdir(join(f.root, 'Eget material')), []);
});


for (const phase of ['journal', 'publication']) {
  test(`held ancestor identities detect a later ${phase} directory swap`, { concurrency: false, skip: process.platform === 'win32' }, async t => {
    const f = await fixture(t), outside = join(f.root, '..', 'outside');
    fs.mkdirSync(outside);
    const directory = join(f.root, phase === 'publication' ? 'Eget material' : '_system/own-work/material');
    const original = fs.promises.open;
    let swapped = false;
    fs.promises.open = async function(path, flags, ...rest) {
      const handle = await original.call(this, path, flags, ...rest);
      if (!swapped && path === directory && flags & fs.constants.O_DIRECTORY) {
        fs.renameSync(directory, directory + '-held');
        fs.symlinkSync(outside, directory);
        swapped = true;
      }
      return handle;
    };
    syncBuiltinESMExports();
    let reply;
    try { reply = await f.add.add(request()); }
    finally { fs.promises.open = original; syncBuiltinESMExports(); }
    assert.equal(swapped, true);
    assert.equal(reply.ok, false);
    assert.deepEqual(await readdir(outside), []);
  });
}

for (const linuxOrder of [false, true]) test(`the documented same-user rename window returns UNKNOWN and keeps pending evidence${linuxOrder ? ' (Linux order)' : ''}`, { concurrency: false, skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t), req = request(), outside = join(f.root, '..', 'outside');
  fs.mkdirSync(outside);
  const directory = join(f.root, '_system/own-work/material'), original = fs.promises.rename, originalOpen = fs.promises.open;
  const platform = Object.getOwnPropertyDescriptor(process, 'platform'), directories = new Map();
  let swapped = false;
  const mapped = path => {
    const relative = /^\/proc\/self\/fd\/(\d+)\/(.+)$/.exec(String(path));
    const parent = relative && directories.get(Number(relative[1]));
    return parent && linuxOrder && platform.value !== 'linux'
      ? join(parent === directory && swapped ? directory + '-held' : parent, relative[2]) : path;
  };
  fs.promises.open = async function(path, flags, ...rest) {
    // Model descriptor-relative lookup on macOS, including the renamed folder.
    const handle = await originalOpen.call(this, mapped(path), flags, ...rest);
    if (flags & fs.constants.O_DIRECTORY) directories.set(handle.fd, String(path));
    return handle;
  };
  fs.promises.rename = async function(from, to) {
    if (!swapped && basename(String(to)) === req.operationId + '.json') {
      fs.copyFileSync(mapped(from), join(outside, basename(String(from))));
      fs.renameSync(directory, directory + '-held');
      fs.symlinkSync(outside, directory);
      swapped = true;
    }
    return original.call(this, mapped(from), mapped(to));
  };
  syncBuiltinESMExports();
  let reply;
  try {
    if (linuxOrder) Object.defineProperty(process, 'platform', { ...platform, value: 'linux' });
    reply = await f.add.add(req);
  } finally {
    Object.defineProperty(process, 'platform', platform);
    fs.promises.rename = original; fs.promises.open = originalOpen; syncBuiltinESMExports();
  }
  assert.equal(swapped, true);
  assert.equal(reply.code, 'UNKNOWN'); assert.equal(reply.effect, 'unknown');
  if (linuxOrder || platform.value === 'linux') {
    // The held rename retains the pending record, but the changed binding is still UNKNOWN.
    assert.deepEqual(await readdir(directory + '-held'), [req.operationId + '.json']);
    const record = JSON.parse(await readFile(join(directory + '-held', req.operationId + '.json'), 'utf8'));
    assert.equal(record.operationId, req.operationId); assert.equal(record.receipt, null);
    assert.equal(record.plan.revision, hash(Buffer.from('Example\n')));
    const copied = await readdir(outside);
    assert.equal(copied.length, 1); assert.equal(copied[0].startsWith(req.operationId + '.json.pending-'), true);
    assert.deepEqual(await readFile(join(outside, copied[0])), await readFile(join(directory + '-held', req.operationId + '.json')));
  } else {
    assert.equal((await readdir(directory + '-held')).some(name => name.includes('.pending-')), true);
    // Node cannot prevent this final check-to-rename window; it must never claim success.
    assert.deepEqual(await readdir(outside), [req.operationId + '.json']);
  }
  assert.deepEqual(await readdir(join(f.root, 'Eget material')), []);
});

test('switching the default inbox keeps earlier receipt lookup read-only and confines new adds', async t => {
  const f = await fixture(t), oldRequest = request();
  const saved = await f.add.add(oldRequest); assert.equal(saved.ok, true);
  const store = await OwnWorkStore.connectFolder(f.root, 'Osorterat', f.options.workspace);
  const inbox = new MaterialAdd({ ...f.options, under: workspaceReadRef('Osorterat'), lookupFolders: ['Eget material'], store: async () => store });
  const recordPath = join(f.root, '_system/own-work/material', `${oldRequest.operationId}.json`);
  const record = await readFile(recordPath), content = await readFile(join(f.root, 'Eget material', saved.receipt.name));
  assert.deepEqual((await inbox.lookup({ operationId: oldRequest.operationId })).receipt, saved.receipt);
  assert.equal((await inbox.add(oldRequest)).code, 'NOT_FOUND');
  assert.deepEqual(await readFile(recordPath), record);
  assert.deepEqual(await readFile(join(f.root, 'Eget material', saved.receipt.name)), content);
  const added = await inbox.add(request({ under: workspaceReadRef('Osorterat') }));
  assert.equal(added.ok, true);
  assert.equal(added.receipt.ref, workspaceReadRef(`Osorterat/${added.receipt.name}`));
  assert.deepEqual(await readdir(join(f.root, 'Eget material')), [saved.receipt.name, saved.receipt.name + '.ps.json']);
});

test('Linux material saving reports missing procfs without a named-path fallback', { concurrency: false, skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t), original = fs.promises.open;
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  fs.promises.open = async (path, ...args) => {
    if (String(path).startsWith('/proc/self/fd/')) throw Object.assign(new Error('Fabricated missing procfs'), { code: 'ENOENT' });
    return original(path, ...args);
  };
  syncBuiltinESMExports();
  let reply;
  try {
    Object.defineProperty(process, 'platform', { ...platform, value: 'linux' });
    reply = await f.add.add(request());
  } finally {
    Object.defineProperty(process, 'platform', platform); fs.promises.open = original; syncBuiltinESMExports();
  }
  assert.equal(reply.ok, false);
  assert.deepEqual(reply.reason, { code: 'WRITER_UNAVAILABLE', message: heldFolderUnavailable.sv });
  assert.deepEqual(reply.personTexts,heldFolderUnavailable);assert.doesNotMatch(JSON.stringify(reply),/procfs/);
  assert.deepEqual(await readdir(join(f.root, 'Eget material')), []);
});

for (const phase of ['prepared', 'published']) test(`material ${phase} retry never republishes a missing file and uses the neutral tombstone answer`, async t => {
  const f = await fixture(t), req = request();
  const interrupted = new MaterialAdd({ ...f.options, fault: at => { if (at === phase) throw Error('Injected fault'); } });
  assert.equal((await interrupted.add(req)).code, 'UNKNOWN');
  const path = join(f.root, '_system/own-work/material', `${req.operationId}.json`), record = JSON.parse(await readFile(path));
  if (phase === 'published') await rm(join(f.root, 'Eget material', record.plan.name));
  const before = await readFile(path);
  assert.equal((await f.add.lookup({ operationId: req.operationId })).code, 'UNKNOWN');
  assert.deepEqual(await readFile(path), before, 'lookup does not clear the plan');
  for (const reply of [await f.add.add(req), await new MaterialAdd(f.options).add(req)]) {
    assert.equal(reply.code, 'NOT_FOUND'); assert.equal(reply.effect, 'none');
    assert.match(reply.message, /Den sparningen går inte att hitta.*Det säger inte/);
    assert.match(reply.personTexts.en, /That save cannot be found.*does not tell.*Look in your study folder/);
    assert.doesNotMatch(reply.personTexts.en, /Nothing.*saved|file was not found/);
  }
  assert.deepEqual(JSON.parse(await readFile(path)), { format: 2, state: 'deleted', operationId: req.operationId });
  assert.deepEqual(await readdir(join(f.root, 'Eget material')), phase === 'published' ? ['Example.txt.ps.json'] : []);
});

test('prepared material replay keeps its plan when the existing file cannot be read', async t => {
  const f = await fixture(t), req = request();
  const interrupted = new MaterialAdd({ ...f.options, fault: phase => { if (phase === 'published') throw Error('Injected fault'); } });
  assert.equal((await interrupted.add(req)).code, 'UNKNOWN');
  const path = join(f.root, '_system/own-work/material', `${req.operationId}.json`), before = await readFile(path);
  const record = JSON.parse(before), target = join(f.root, 'Eget material', record.plan.name);
  const original = fs.promises.open;
  fs.promises.open = async (path, ...args) => {
    if (String(path) === target) throw Object.assign(Error('Injected read failure'), { code: 'EACCES' });
    return original(path, ...args);
  };
  syncBuiltinESMExports();
  try { assert.equal((await f.add.add(req)).code, 'UNKNOWN'); }
  finally { fs.promises.open = original; syncBuiltinESMExports(); }
  assert.deepEqual(await readFile(path), before);
  assert.equal((await f.add.add(req)).ok, true);
});

test('confirmed material replay rechecks result admission without clearing an existing entry', async t => {
  const f = await fixture(t), req = request(), saved = await f.add.add(req);
  assert.equal(saved.ok, true);
  const path = join(f.root, '_system/own-work/material', `${req.operationId}.json`), before = await readFile(path);
  const target = join(f.root, 'Eget material', saved.receipt.name);
  await rm(target); await fs.promises.mkdir(target);
  const reply = await f.add.add(req);
  assert.equal(reply.code, 'NOT_FOUND'); assert.equal(reply.effect, 'none');
  assert.deepEqual(await readFile(path), before);
});

test('a reused filename cannot lose its opaque marking to an earlier import receipt', async t => {
  const f = await fixture(t);
  const earlier = await f.add.add(request({ operationId: 'ffffffff-ffff-4fff-8fff-ffffffffffff', name: 'Reused.txt' }));
  assert.equal(earlier.ok, true);
  await rm(join(f.root, 'Eget material', earlier.receipt.name));
  const opaque = await f.add.add(request({ operationId: '00000000-0000-4000-8000-000000000001', name: 'Reused.txt', mediaType: 'application/octet-stream' }));
  assert.equal(opaque.ok, true);
  const read = await f.options.reads.read({ ref: opaque.receipt.ref });
  assert.equal(read.mediaType, 'application/octet-stream'); assert.equal(read.inert, true); assert.equal(read.encoding, 'base64');
});

test('an admitted maximum-length filename is preserved and a longer collision suffix is refused before publication', async t => {
  const f = await fixture(t), name = 'å'.repeat(125) + '.txt';
  const first = await f.add.add(request({ name }));
  assert.equal(first.ok, true); assert.equal(first.receipt.name, name);
  const second = await f.add.add(request({ name }));
  assert.equal(second.code, 'NOT_ADMITTED'); assert.equal(second.effect, 'none');
  assert.deepEqual((await readdir(join(f.root, 'Eget material'))).map(name => name.normalize('NFC')), [name, ...first.receipt.sidecar === 'saved' ? [name + '.ps.json'] : []]);
});

test('matching XML, HTML and SVG imports retain plain-text inert attachment reads', async t => {
  const f = await fixture(t);
  for (const [mediaType, name] of [['application/xml', 'Fabricated.xml'], ['text/html', 'Fabricated.html'],
    ['text/html', 'Fabricated.htm'], ['image/svg+xml', 'Fabricated.svg']]) {
    const reply = await f.add.add(request({ mediaType, name }));
    assert.equal(reply.ok, true); assert.equal(reply.receipt.name, name);
    const read = await f.options.reads.read({ ref: reply.receipt.ref });
    assert.equal(read.mediaType, 'text/plain'); assert.equal(read.encoding, 'utf-8');
    assert.equal(read.disposition, 'attachment'); assert.equal(read.inert, true); assert.equal(read.content, 'Example\n');
  }
});

for (const extension of ['.bat', '.exe', '.lnk', '.hta', '.js', '.ps1', '.cmd', '.scr']) test(`stored executable extension is neutralised: ${extension}`, async t => {
  const f = await fixture(t), name = 'Anteckningar.txt' + extension;
  for (const mediaType of ['application/octet-stream', 'text/plain']) {
    const reply = await f.add.add(request({ name, mediaType }));
    assert.equal(reply.ok, true);
    assert.equal(reply.receipt.name, name + (mediaType === 'text/plain' ? '.txt' : '.bin'));
    assert.equal(await readFile(join(f.root, 'Eget material', reply.receipt.name), 'utf8'), 'Example\n');
  }
});

test('every accepted media type appends its own extension to an unsafe name', { timeout: testTime(300_000) }, async t => {
  const f = await fixture(t);
  const extensions = { 'text/plain': '.txt', 'text/markdown': '.md', 'text/csv': '.csv', 'text/tab-separated-values': '.tsv', 'text/html': '.html',
    'application/json': '.json', 'application/pdf': '.pdf', 'application/octet-stream': '.bin', 'application/xml': '.xml', 'application/yaml': '.yaml',
    'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/svg+xml': '.svg' };
  const module = await import('../dist/material-add.js');
  assert.deepEqual(module.accepts.toSorted(), Object.keys(extensions).sort());
  for (const [mediaType, extension] of Object.entries(extensions)) {
    const name = extension.slice(1) + '.BAT';
    const reply = await f.add.add(request({ name, mediaType }));
    assert.equal(reply.receipt.name, name + extension);
    const own = await f.add.add(request({ name: 'Own' + extension, mediaType }));
    assert.equal(own.receipt.name, 'Own' + extension);
  }
});

test('the fixed ordinary extension allowlist preserves document, image, audio and data names', { timeout: testTime(300_000) }, async t => {
  const f = await fixture(t), module = await import('../dist/material-add.js');
  const allowed = '.doc .docx .odt .rtf .pages .xls .xlsx .ods .ppt .pptx .odp .pdf .txt .md .csv .tsv .json .xml .yaml .yml .html .htm .png .jpg .jpeg .gif .webp .heic .mp3 .m4a .wav .mp4 .mov'.split(' ');
  assert.deepEqual(module.ordinaryStoredExtensions, allowed);
  for (const extension of allowed) {
    const name = 'Fabricated' + extension.toUpperCase();
    assert.equal((await f.add.add(request({ name, mediaType: 'application/octet-stream' }))).receipt.name, name);
  }
  assert.equal((await f.add.add(request({ name: 'k.zip', mediaType: 'application/octet-stream' }))).receipt.name, 'k.zip.bin');
  assert.equal((await f.add.add(request({ name: 'Extensionless', mediaType: 'image/png' }))).receipt.name, 'Extensionless');
});

for (const control of ['\u202e', '\u200b', '\u2066', '\ufeff']) test(`format controls refuse before recording: ${control.codePointAt(0).toString(16)}`, async t => {
  const f = await fixture(t);
  assert.equal((await f.add.add(request({ name: 'Fabricated' + control + '.txt' }))).code, 'INVALID_INPUT');
  await assert.rejects(readdir(join(f.root, '_system/own-work/material')), { code: 'ENOENT' });
  const { materialRecordSchema } = await import('../dist/material-record.js');
  const req = request(), saved = await f.add.add(req);
  const record = JSON.parse(await readFile(join(f.root, '_system/own-work/material', req.operationId + '.json')));
  record.plan.name = 'Fabricated' + control + '.txt';
  assert.equal(materialRecordSchema.safeParse(record).success, false);
});

for (const replacement of ['folder', 'oversized']) test(`prepared material retry tombstones a proven ${replacement} mismatch`, async t => {
  const f = await fixture(t), req = request();
  const interrupted = new MaterialAdd({ ...f.options, fault: phase => { if (phase === 'published') throw Error('Injected fault'); } });
  assert.equal((await interrupted.add(req)).code, 'UNKNOWN');
  const path = join(f.root, '_system/own-work/material', req.operationId + '.json'), record = JSON.parse(await readFile(path));
  const target = join(f.root, 'Eget material', record.plan.name);
  await rm(target);
  if (replacement === 'folder') await fs.promises.mkdir(target); else await writeFile(target, Buffer.alloc(1048577));
  const reply = await f.add.add(req);
  assert.equal(reply.code, 'NOT_FOUND'); assert.equal(reply.effect, 'none');
  assert.deepEqual(JSON.parse(await readFile(path)), { format: 2, state: 'deleted', operationId: req.operationId });
  assert.equal((await f.add.add(request())).ok, true);
});

test('first publication collision refuses without changing the existing file or reporting an unknown effect', async t => {
  const f = await fixture(t), req = request();
  const racing = new MaterialAdd({ ...f.options, fault: phase => {
    if (phase === 'prepared') fs.writeFileSync(join(f.root, 'Eget material', req.name), 'Fabricated existing bytes');
  } });
  const reply = await racing.add(req);
  assert.equal(reply.ok, false); assert.equal(reply.effect, 'none'); assert.equal(reply.code, 'NOT_WRITABLE');
  assert.equal(reply.receipt.outcome, 'refused');
  assert.equal(Object.hasOwn(reply.receipt, 'changes'), false);
  assert.equal(await readFile(join(f.root, 'Eget material', req.name), 'utf8'), 'Fabricated existing bytes');
  assert.deepEqual((await f.add.add(req)).receipt, reply.receipt);
  await assert.rejects(readFile(join(f.root, '_system/logs/events.jsonl')), { code: 'ENOENT' });
  assert.equal((await f.add.add(request())).ok, true);
});

for (const replacement of ['folder', 'oversized']) test(`first publication collision with ${replacement} refuses and leaves new adds available`, async t => {
  const f = await fixture(t), req = request();
  const racing = new MaterialAdd({ ...f.options, fault: phase => {
    if (phase !== 'prepared') return;
    const target = join(f.root, 'Eget material', req.name);
    if (replacement === 'folder') fs.mkdirSync(target); else fs.writeFileSync(target, Buffer.alloc(1048577));
  } });
  const reply = await racing.add(req);
  assert.equal(reply.code, 'NOT_WRITABLE'); assert.equal(reply.effect, 'none');
  assert.equal(reply.receipt.outcome, 'refused');
  assert.equal((await f.add.add(request())).ok, true);
});

for (const [mediaType, name] of [['application/pdf', 'Constructed.pdf'], ['image/png', 'Constructed.png'], ['image/svg+xml', 'Constructed.svg'], ['application/octet-stream', 'Constructed.bin']]) {
  test(`confirmed ${mediaType} import explains text-reading limits in both languages on add, replay and lookup`, async t => {
    const f = await fixture(t), req = request({ mediaType, name });
    for (const reply of [await f.add.add(req), await f.add.add(req), await f.add.lookup({ operationId: req.operationId })]) {
      assert.equal(reply.receipt.outcome, 'confirmed');
      assert.match(reply.message, /Grindvakten är inte igång/);
      assert.match(reply.message, /kan ännu inte läsa.*som text/);
      assert.equal(reply.message, reply.personTexts.sv);
      assert.match(reply.personTexts.en, /gatekeeper is not running/);
      assert.match(reply.personTexts.en, /cannot yet read.*as text/);
    }
  });
}

for (const damage of ['older-format', 'invalid-format', 'damaged-json']) test(`unreadable material evidence reports ${damage} without blocking byte reads`, async t => {
  const f = await fixture(t), req = request();
  const saved = await f.add.add(req);
  const intactRequest = request({ name: 'Intact.txt' });
  const intact = await f.add.add(intactRequest);
  const record = join(f.root, '_system/own-work/material', req.operationId + '.json');
  const value = JSON.parse(await readFile(record, 'utf8'));
  const damaged = damage === 'damaged-json' ? '{Fabricated private record' : JSON.stringify({ ...value, format: damage === 'older-format' ? 1 : 3, privateMarker: 'Fabricated private record' });
  await writeFile(record, damaged);
  await writeFile(join(f.root, 'Eget material/Unrelated.txt'), 'Fabricated unrelated bytes.');
  for (const ref of [saved.receipt.ref, workspaceReadRef('Eget material/Unrelated.txt')]) {
    const read = await f.options.reads.read({ ref });
    assert.equal(read.ok, true); assert.equal(read.encoding, 'base64');
    assert.equal(read.mediaType, 'application/octet-stream'); assert.equal(read.scan, undefined);
    assert.equal(read.warning.code, 'UNREADABLE_OPERATION');
    assert.match(read.warning.personTexts.en, damage === 'older-format' ? /older version.*new study folder.*copy your files/ : /save record cannot be read/);
    assert.equal(read.warning.message, read.warning.personTexts.sv);
    assert.equal(JSON.stringify(read).includes('Fabricated private record'), false);
  }
  const tree = await f.options.reads.tree({ under });
  assert.equal(tree.ok, true); assert.equal(tree.entries.length, 5);
  const intactEntry = tree.entries.find(entry => entry.ref === intact.receipt.ref);
  assert.equal(intactEntry.scan, 'unscanned');
  const intactRead = await f.options.reads.read({ ref: intact.receipt.ref });
  assert.equal(intactRead.encoding, 'utf-8');
  assert.equal(intactRead.content, Buffer.from(intactRequest.content, 'base64').toString('utf8'));
  assert.equal(intactRead.scan, 'unscanned');
  assert.equal(intactRead.warning.code, 'UNREADABLE_OPERATION');
  assert.equal(JSON.stringify([tree, intactRead]).includes('Fabricated private record'), false);
  assert.equal(tree.warning.code, 'UNREADABLE_OPERATION');
  assert.deepEqual(tree.warning.personTexts, intactRead.warning.personTexts);
  assert.match(tree.warning.personTexts.en, damage === 'older-format' ? /older version.*new study folder.*copy your files/ : /save record cannot be read/);
  // This id may already have published bytes; a new id has made no change.
  for (const [action, effect, lookup] of [[() => f.add.lookup({ operationId: req.operationId }), 'unknown', true], [() => f.add.add(req), 'unknown', false], [() => f.add.add(request()), 'none', false]]) {
    const reply = await action();
    assert.equal(reply.code, 'UNREADABLE_OPERATION');
    assert.equal(reply.effect, effect);
    assert.ok(reply.personTexts.sv); assert.ok(reply.personTexts.en);
    const expected = damage === 'older-format'
      ? 'This study folder was made by an older version. No files were changed. You can set up a new study folder and copy your files over.'
      : 'A save record cannot be read. The details of the earlier save cannot be confirmed.';
    assert.equal(reply.personTexts.en, expected + (lookup ? ' It is not possible to tell whether the earlier save completed. Look for the file in your study folder.' : ''));
    if (lookup) assert.match(reply.personTexts.sv, /inte att avgöra.*tidigare sparningen.*Leta efter filen/);
    assert.equal(JSON.stringify(reply).includes('Fabricated private record'), false);
  }
  assert.equal(await readFile(record, 'utf8'), damaged);
});

for (const historical of [{ route: 'client', client: 'stdio' }, undefined, { route: 'ai', client: 'historical-client' }]) {
  test(`interrupted material publication retains its caller: ${JSON.stringify(historical)}`, async t => {
    const f = await fixture(t), req = request();
    const first = new MaterialAdd({ ...f.options, fault: phase => { if (phase === 'published') throw Error('Fabricated interruption'); } });
    assert.equal((await first.add(req)).effect, 'unknown');
    const path = join(f.root, '_system/own-work/material', req.operationId + '.json'), record = JSON.parse(await readFile(path));
    if (historical) record.caller = historical; else delete record.caller;
    await writeFile(path, JSON.stringify(record));
    const second = new MaterialAdd({ ...f.options, caller: { route: 'client', client: 'new-reader' } });
    if (historical?.route !== 'client') {
      const before = await readFile(path);
      for (const answer of [await second.add(req), await second.lookup({ operationId: req.operationId })]) {
        assert.equal(answer.code, 'NOT_FOUND'); assert.equal(answer.effect, 'none'); assert.equal(answer.receipt, undefined);
      }
      assert.deepEqual(await readFile(path), before); return;
    }
    const saved = await second.add(req);
    assert.equal(saved.receipt.outcome, 'confirmed'); assert.deepEqual(saved.receipt.caller, historical);
    assert.equal(Object.hasOwn(saved.receipt, 'caller'), historical !== undefined);
    const events = await readRows(join(f.root, '_system/logs/events.jsonl'));
    assert.deepEqual(events.at(-1).caller, historical);
    assert.equal(Object.hasOwn(events.at(-1), 'caller'), historical !== undefined);
  });
}

for (const [name, mediaType, bytes] of [
  ['Ordinary.md', 'text/markdown', Buffer.from('---\ntitle: Fabricated note\n---\nAnteckning om motorn, parts: kolv och vevstake\nps: glöm inte boken\n')],
  ['Ordinary.bin', 'application/octet-stream', Buffer.concat([Buffer.from([0, 255, 128]), Buffer.from('Engine, parts: piston\nps: reminder\n')])],
]) test(`ordinary body keys remain importable in ${name}`, async t => {
  const f = await fixture(t);
  const reply = await f.add.add(request({ name, mediaType, content: bytes.toString('base64') }));
  assert.equal(reply.ok, true);
  assert.deepEqual(await readFile(join(f.root, 'Eget material', name)), bytes);
});

for (const [mediaType, name] of [['text/plain', 'Constructed.txt'], ['text/markdown', 'Constructed.md'], ['application/json', 'Constructed.json'], ['application/xml', 'Constructed.xml'], ['application/yaml', 'Constructed.yaml']]) {
  test(`UTF-8 add preserves exact bytes and encoding-independent replay for ${mediaType}`, async t => {
    const f = await fixture(t), content = '\uFEFF  Constructed å e\u0301 😀\r\nLast line without a newline  ';
    const req = request({ name, mediaType, encoding: 'utf-8', content, source: { kind: 'excerpt', note: 'Constructed source note' } });
    const bytes = Buffer.from(content), base64 = { ...req, encoding: 'base64', content: bytes.toString('base64') };
    const implicit = { ...base64 }; delete implicit.encoding;
    assert.equal(addDigest(req), addDigest(base64)); assert.equal(addDigest(req), addDigest(implicit));
    const saved = await f.add.add(req); assert.equal(saved.receipt?.outcome, 'confirmed');
    assert.deepEqual(await readFile(join(f.root, 'Eget material', saved.receipt.name)), bytes);
    for (const replay of [base64, implicit]) assert.deepEqual((await new MaterialAdd(f.options).add(replay)).receipt, saved.receipt);
    assert.deepEqual((await new MaterialAdd(f.options).lookup({ operationId: req.operationId })).receipt, saved.receipt);
    assert.notEqual(addDigest(req), addDigest({ ...req, source: { ...req.source, note: 'Another constructed source note' } }));
    assert.notEqual(addDigest(req), addDigest({ ...req, extra: true }));
  });
}
for (const extra of [{ encoding: 'utf-16' }, { encoding: null }, { content: 3 },
  { encoding: 'utf-8', content: '\ud800' }, { encoding: 'utf-8', content: '\udfff' },
  { encoding: 'utf-8', content: 'Constructed bytes', mediaType: 'image/png' },
  { encoding: 'utf-8', content: 'Constructed bytes', mediaType: 'application/octet-stream' }]) {
  test(`invalid add text encoding refuses before any record: ${JSON.stringify(extra)}`, async t => {
    const f = await fixture(t), reply = await f.add.add(request(extra));
    assert.equal(reply.code, 'INVALID_INPUT'); assert.equal(reply.effect, 'none');
    await assert.rejects(readdir(join(f.root, '_system/own-work/material')), { code: 'ENOENT' });
    assert.deepEqual(await readdir(join(f.root, 'Eget material')), []);
  });
}
test('UTF-8 add enforces the decoded byte limit and base64 still preserves invalid UTF-8 bytes', async t => {
  const f = await fixture(t);
  for (const content of ['å'.repeat(524289), 'a'.repeat(1048577)]) {
    const refused = await f.add.add(request({ encoding: 'utf-8', content }));
    assert.equal(refused.code, 'TOO_LARGE');
    assert.equal(refused.effect, 'none');
    await assert.rejects(readdir(join(f.root, '_system/own-work/material')), { code: 'ENOENT' });
  }
  assert.deepEqual(await readdir(join(f.root, 'Eget material')), []);
  const bytes = Buffer.from([0xff, 0x80, 0xc0]);
  const saved = await f.add.add(request({ content: bytes.toString('base64') }));
  assert.equal(saved.receipt?.outcome, 'confirmed');
  assert.deepEqual(await readFile(join(f.root, 'Eget material', saved.receipt.name)), bytes);
});

for (const [name, content] of [['Constructed.txt', '  Fabricated å\r\nLast line  '], ['Constructed.md', '# Fabricated\n'], ['Constructed.json', '{"fabricated":true}'], ['Constructed.yml', 'fabricated: true\n']]) {
  test(`omitted mediaType derives text from ${name} without replacing the sent digest`, async t => {
    const f = await fixture(t), req = request({ name, content, encoding: 'utf-8' }); delete req.mediaType;
    const bytes = Buffer.from(content), digest = hash('{"changes":{"mediaType":null,"sha256":"' + hash(bytes) + '","source":null},"expectedRevision":null,"target":{"add":{"name":' + JSON.stringify(name) + ',"under":' + JSON.stringify(under) + '}}}');
    assert.equal(addDigest(req), digest);
    const saved = await f.add.add(req); assert.equal(saved.receipt?.outcome, 'confirmed');
    assert.deepEqual(await readFile(join(f.root, 'Eget material', saved.receipt.name)), bytes);
    const restarted = new MaterialAdd(f.options);
    assert.deepEqual((await restarted.add({ ...req, encoding: 'base64', content: bytes.toString('base64') })).receipt, saved.receipt);
    assert.equal((await restarted.add({ ...req, mediaType: 'text/plain' })).code, 'OPERATION_MISMATCH');
    assert.deepEqual((await restarted.lookup({ operationId: req.operationId })).receipt, saved.receipt);
  });
}
for (const [name, bytes, encoding] of [
  ['Constructed.unknown', Buffer.from('Fabricated text')],
  ['Constructed.txt', Buffer.from([0xff])],
  ['Constructed.txt', Buffer.from('89504e470d0a1a0a', 'hex')],
  ['Constructed.pdf', Buffer.from('%PDF-1.7\n'), 'utf-8'],
  ['Constructed.bin', Buffer.from('Fabricated opaque bytes'), 'utf-8'],
]) test(`undecidable or non-text UTF-8 mediaType refuses before recording: ${name}/${encoding ?? 'base64'}`, async t => {
  const f = await fixture(t), req = request({ name, content: bytes.toString(encoding === 'utf-8' ? 'utf8' : 'base64'), ...(encoding ? { encoding } : {}) }); delete req.mediaType;
  const reply = await f.add.add(req);
  assert.equal(reply.code, 'INVALID_INPUT'); assert.equal(reply.effect, 'none');
  assert.deepEqual(reply.reason.detail, { fields: ['mediaType'] });
  await assert.rejects(readdir(join(f.root, '_system/own-work/material')), { code: 'ENOENT' });
  assert.deepEqual(await readdir(join(f.root, 'Eget material')), []);
});
test('omitted binary mediaType derives from exact signatures and keeps outside-list refusals recorded', async t => {
  const f = await fixture(t), bytes = Buffer.from('89504e470d0a1a0a', 'hex');
  const req = request({ name: 'Constructed.png', content: bytes.toString('base64') }); delete req.mediaType;
  const saved = await f.add.add(req); assert.equal(saved.receipt?.outcome, 'confirmed');
  const record = JSON.parse(await readFile(join(f.root, '_system/own-work/material', req.operationId + '.json'), 'utf8'));
  assert.equal(record.plan.mediaType, 'image/png');
  assert.deepEqual(saved.receipt.changes, { mediaType: 'image/png' });
  assert.deepEqual(await readFile(join(f.root, 'Eget material', saved.receipt.name)), bytes);
  const outside = { ...req, operationId: randomUUID(), name: 'Constructed.webp', content: Buffer.from('RIFF0000WEBP').toString('base64') };
  const refused = await f.add.add(outside); assert.equal(refused.code, 'UNSUPPORTED_FORMAT'); assert.equal(refused.receipt.outcome, 'refused');
  assert.deepEqual((await new MaterialAdd(f.options).lookup({ operationId: outside.operationId })).receipt, refused.receipt);
  const explicit = await f.add.add({ ...req, operationId: randomUUID(), mediaType: 'text/plain' });
  assert.equal(explicit.receipt?.outcome, 'confirmed', 'A supplied type retains its existing treatment');
});

test('media-type signatures compare exact bytes without clearing their high bits', async t => {
  const f = await fixture(t);
  for (const [name, text] of [['Constructed.pdf', '%PDF-'], ['Constructed.webp', 'RIFF0000WEBP']]) {
    const bytes = Buffer.from(text).map(byte => byte | 0x80);
    const req = request({ name, content: bytes.toString('base64') }); delete req.mediaType;
    const refused = await f.add.add(req);
    assert.equal(refused.code, 'INVALID_INPUT'); assert.deepEqual(refused.reason.detail, { fields: ['mediaType'] });
    await assert.rejects(readFile(join(f.root, '_system/own-work/material', req.operationId + '.json')), { code: 'ENOENT' });
  }
});
