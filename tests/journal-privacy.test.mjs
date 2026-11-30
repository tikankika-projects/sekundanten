import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, realpath, rm, readFile, readdir, writeFile, rename, mkdir, link } from 'node:fs/promises';
import { publicationName } from '../dist/publication-temporary.js';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { fixtureTemporaryParent } from '../tools/fixture-directory.mjs';
import { WorkspaceInit } from '../dist/init-workspace.js';
import { OwnWorkStore } from '../dist/own-work-store.js';
import { MaterialAdd } from '../dist/material-add.js';
import { WorkspaceRead, workspaceReadRef } from '../dist/workspace-read.js';
async function fixture(t, fault) {
  const parent = await realpath(await mkdtemp(join(await fixtureTemporaryParent(), 'sek-journal-')));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const root = join(parent, 'study'), own = 'Eget material';
  const init = await WorkspaceInit.configure(process.cwd(), parent, 'test', { stateDir: join(parent, 'state') });
  const ask = await init.run({ location: root });
  const made = await init.run({ location: root, confirm: ask.confirmation.token });
  assert.equal(made.ok, true);
  const connect = hook => OwnWorkStore.connectFolder(root, own, made.workspace.ref, hook);
  return { root, own, ref: made.workspace.ref, connect, store: await connect(fault) };
}
const request = () => ({ operationId: randomUUID(), title: 'Fabricated privacy heading — ö', text: 'Fabricated private prose for the journal test.\n' });
const record = (f, kind, id) => join(f.root, '_system/own-work', kind, id + '.json');
const load = path => readFile(path, 'utf8').then(JSON.parse);
async function privateFiles(root) {
  const texts = [];
  for (const item of await readdir(root, { withFileTypes: true })) {
    const path = join(root, item.name);
    if (item.isDirectory()) texts.push(await privateFiles(path)); else texts.push(await readFile(path, 'utf8'));
  }
  return texts.join('\n');
}
const keys = (value, expected) => assert.deepEqual(Object.keys(value).sort(), expected.sort());
const tombstone = id => ({ format: 2, state: 'deleted', operationId: id });
for (const phase of ['after_create_prepared', 'after_create_published', 'after_create_confirmed']) {
  test(`create ${phase} keeps only closed text-free record fields`, async t => {
    const f = await fixture(t, at => { if (at === phase) throw Error('Injected fault'); }), req = request();
    await assert.rejects(f.store.create(req, 'learner'));
    const saved = await load(record(f, 'created', req.operationId));
    keys(saved, ['caller', 'format', 'state', 'operationId', 'actor', 'requestDigest', 'target', 'revision', 'at', 'instance', 'name', 'ref', ...(saved.state === 'prepared' ? ['receiptPending'] : [])]);
    assert.equal(saved.ref, workspaceReadRef(`${f.own}/${saved.name}`));
    assert.deepEqual(saved.caller, { route: 'client', client: 'stdio' });
    const all = await privateFiles(join(f.root, '_system'));
    // Original names are receipt metadata by the lead's ruling; request fields and bodies remain forbidden.
    for (const text of [req.text, Buffer.from(req.text).toString('base64')]) assert.equal(all.includes(text), false);
    const restarted = await f.connect();
    if (phase === 'after_create_prepared') {
      await assert.rejects(restarted.create(req, 'learner'), { code: 'NOT_FOUND', effect: 'none' });
      assert.deepEqual(await load(record(f, 'created', req.operationId)), tombstone(req.operationId));
      assert.deepEqual(await readdir(join(f.root, f.own)), []);
    } else assert.equal((await restarted.create(req, 'learner')).state, 'confirmed');
  });
}
test('commit phases and no-change records have no body, title or encoded copies anywhere in the system folder', async t => {
  const f = await fixture(t), first = await f.store.create({ ...request(), title: 'Initial fixture', text: 'Initial fixture.\n' }, 'learner');
  for (const phase of ['after_prepared', 'after_published', 'after_confirmed', 'no_change']) {
    const req = { ...request(), title: 'Fabricated ' + phase + ' heading — ö', text: 'Fabricated private passage for ' + phase + '.\n' }, current = await f.store.read(first.target, 'learner');
    const commit = { target: first.target, operationId: req.operationId, expectedRevision: current.revision,
      changes: { properties: { set: { title: phase === 'no_change' ? current.properties.title : req.title } },
        blocks: [{ id: current.blocks[0].id, text: phase === 'no_change' ? current.blocks[0].text : req.text }] } };
    const store = await f.connect(at => { if (at === phase) throw Error('Injected fault'); });
    if (phase === 'no_change') assert.equal((await store.commit(commit, 'learner')).state, 'no_change');
    else await assert.rejects(store.commit(commit, 'learner'));
    const saved = await load(record(f, 'journal', req.operationId));
    keys(saved, ['caller', 'format', 'state', 'target', 'operationId', 'actor', 'requestDigest', 'beforeRevision', 'resultingRevision', 'receiptDetails', ...(saved.state === 'prepared' ? ['preparedAt', 'observedRevision'] : [])]);
    assert.deepEqual(saved.caller, { route: 'client', client: 'stdio' });
    const all = await privateFiles(join(f.root, '_system'));
    for (const text of [req.title, req.text, Buffer.from(req.title).toString('base64'), Buffer.from(req.text).toString('base64')]) assert.equal(all.includes(text), false);
    if (phase === 'after_prepared') {
      const recovered = await store.recover(first.target, req.operationId, 'learner');
      assert.equal(recovered.state, 'refused'); assert.equal(recovered.code, 'NOT_SAVED'); assert.equal(recovered.effect, 'none');
      assert.equal((await load(record(f, 'journal', req.operationId))).state, 'refused');
    } else if (phase === 'after_published') assert.equal((await store.recover(first.target, req.operationId, 'learner')).state, 'confirmed');
    await assert.rejects((await f.connect()).commit({ ...commit, changes: { properties: { set: { title: 'Different' } } } }, 'learner'), { code: 'OPERATION_CONFLICT' });
  }
});
test('deleted replay is pure on lookup and is tombstoned by a write; renamed and corrupt documents are not deleted', async t => {
  const f = await fixture(t), req = request(), saved = await f.store.create(req, 'learner');
  const path = join(f.root, f.own, saved.name), renamed = join(f.root, f.own, 'Renamed.md');
  await rename(path, renamed);
  assert.equal((await f.store.create(req, 'learner')).name, 'Renamed.md');
  await writeFile(renamed, '---\nsek: [broken\n');
  await assert.rejects(f.store.create(req, 'learner'));
  assert.equal((await load(record(f, 'created', req.operationId))).state, 'confirmed');
  await rm(renamed);
  const commit = { target: saved.target, operationId: randomUUID(), expectedRevision: saved.revision, changes: { properties: { set: { title: 'Changed' } } } };
  await assert.rejects(f.store.create(req, 'learner'), { code: 'NOT_FOUND', effect: 'none' });
  assert.deepEqual(await load(record(f, 'created', req.operationId)), tombstone(req.operationId));
  await assert.rejects(f.store.commit(commit, 'learner'), { code: 'NOT_FOUND', effect: 'none' });
});
test('an unrelated write leaves deleted native and material records until their own replay', async t => {
  const f = await fixture(t), req = request(), saved = await f.store.create(req, 'learner');
  const reads = new WorkspaceRead('fixture', async () => ({ path: f.root, ref: f.ref }));
  const add = new MaterialAdd({ instance: 'fixture', workspace: f.ref, under: workspaceReadRef(f.own), store: async () => f.store, reads });
  const imported = { operationId: randomUUID(), under: workspaceReadRef(f.own), name: 'Fixture.txt', mediaType: 'text/plain', content: Buffer.from('Fabricated import.').toString('base64') };
  const added = await add.add(imported); assert.equal(added.ok, true);
  const before = await Promise.all([record(f, 'created', req.operationId), record(f, 'material', imported.operationId)].map(path => readFile(path)));
  await rm(join(f.root, f.own, saved.name)); await rm(join(f.root, f.own, added.receipt.name));
  const leftover = join(f.root, f.own, '.replacement-' + randomUUID()); await writeFile(leftover, req.text);
  const store = await f.connect();
  await store.create({ ...request(), title: 'Another fixture' }, 'learner');
  for (const [index, [kind, id]] of [['created', req.operationId], ['material', imported.operationId]].entries()) assert.deepEqual(await readFile(record(f, kind, id)), before[index]);
  await assert.rejects(readFile(leftover), { code: 'ENOENT' });
  assert.equal((await add.add(imported)).code, 'NOT_FOUND');
  assert.deepEqual(await load(record(f, 'material', imported.operationId)), tombstone(imported.operationId));
  await assert.rejects(store.create(req, 'learner'), { code: 'NOT_FOUND' });
  assert.deepEqual(await load(record(f, 'created', req.operationId)), tombstone(req.operationId));
});
for (const format of [3, false, null, '2']) test(`creation rejects an invalid format ${JSON.stringify(format)}`, async t => {
  const f = await fixture(t), req = request(); await f.store.create(req, 'learner');
  const path = record(f, 'created', req.operationId), entry = await load(path); entry.format = format;
  await writeFile(path, JSON.stringify(entry));
  await assert.rejects(f.store.create(req, 'learner'), { code: 'UNREADABLE_OPERATION', effect: 'unknown' });
});
test('operation lookup does not sweep a deleted file; recovery clears it to a bare tombstone', async t => {
  const f = await fixture(t), made = await f.store.create(request(), 'learner');
  const commit = { target: made.target, operationId: randomUUID(), expectedRevision: made.revision, changes: { properties: { set: { title: 'Changed fixture' } } } };
  await f.store.commit(commit, 'learner'); await rm(join(f.root, f.own, made.name));
  const path = record(f, 'journal', commit.operationId), before = await readFile(path);
  const restarted = await f.connect();
  await assert.rejects(restarted.inspect(made.target, commit.operationId, 'learner'), { code: 'NOT_FOUND', effect: 'none' });
  assert.deepEqual(await readFile(path), before);
  await assert.rejects(restarted.recover(made.target, commit.operationId, 'learner'), { code: 'NOT_FOUND', effect: 'none' });
  assert.deepEqual(await load(path), tombstone(commit.operationId));
});
test('a publication conflict at the exact journal bound cannot grow beyond the bound', async t => {
  const f = await fixture(t), made = await f.store.create(request(), 'learner');
  const req = { target: made.target, operationId: randomUUID(), expectedRevision: made.revision, changes: { properties: { set: { title: 'Changed fixture' } } } };
  const path = record(f, 'journal', req.operationId), document = join(f.root, f.own, made.name);
  f.store.fault = phase => { if (phase === 'after_prepared') throw Error('Capture preparation'); };
  await assert.rejects(f.store.commit(req, 'learner'));
  const preparedBytes = (await readFile(path)).length; await rm(path);
  const directory = join(f.root, '_system/own-work/journal'), limit = (await f.store.describe('learner')).limits.journalBytes;
  const names = await readdir(directory); let existingBytes = 0;
  for (const name of names) existingBytes += (await readFile(join(directory, name))).length;
  await writeFile(join(directory, 'capacity-padding'), Buffer.alloc(limit - existingBytes - preparedBytes));
  const fs = await import('node:fs');
  f.store.fault = phase => { if (phase === 'after_prepared') fs.appendFileSync(document, '\n'); };
  assert.equal((await f.store.commit(req, 'learner')).state, 'conflict');
  let used = 0; for (const name of await readdir(directory)) used += (await readFile(join(directory, name))).length;
  assert.ok(used <= limit, 'conflict metadata must fit within the admitted preparation');
});
for (const name of ['Renamed.txt', '.Renamed.md']) test(`a native document renamed to ${name} is not deletion`, async t => {
  const f = await fixture(t), req = request(), made = await f.store.create(req, 'learner');
  await rename(join(f.root, f.own, made.name), join(f.root, f.own, name));
  const before = await readFile(record(f, 'created', req.operationId));
  const restarted = await f.connect();
  await restarted.create({ ...request(), title: 'Another fixture' }, 'learner');
  assert.deepEqual(await readFile(record(f, 'created', req.operationId)), before);
  assert.equal((await restarted.create(req, 'learner')).name, name);
});
test('material absence is not deletion after the connected own directory is replaced', async t => {
  const f = await fixture(t), reads = new WorkspaceRead('fixture', async () => ({ path: f.root, ref: f.ref }));
  const add = new MaterialAdd({ instance: 'fixture', workspace: f.ref, under: workspaceReadRef(f.own), store: async () => f.store, reads });
  const req = { operationId: randomUUID(), under: workspaceReadRef(f.own), name: 'Fixture.txt', mediaType: 'text/plain', content: '' };
  assert.equal((await add.add(req)).ok, true);
  const path = record(f, 'material', req.operationId), before = await readFile(path), restarted = await f.connect();
  await rename(join(f.root, f.own), join(f.root, 'Original own folder'));
  const fs = await import('node:fs/promises'); await fs.mkdir(join(f.root, f.own));
  await assert.rejects(restarted.create(request(), 'learner'), { code: 'WORKSPACE_BINDING_CHANGED' });
  assert.deepEqual(await readFile(path), before);
});
test('replacement cleanup refuses a changed ancestor and preserves an outside file', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t); await f.store.create(request(), 'learner');
  const name = '.replacement-' + randomUUID(), outside = join(f.root, 'Outside fixture'), own = join(f.root, f.own);
  const fs = await import('node:fs'), module = await import('node:module');
  await fs.promises.mkdir(outside); await writeFile(join(outside, name), 'Outside fabricated bytes');
  await writeFile(join(own, name), 'Interrupted fabricated bytes');
  const restarted = await f.connect(), original = fs.promises.lstat;
  let swapped = false;
  fs.promises.lstat = async (path, ...args) => {
    const stat = await original(path, ...args);
    if (basename(String(path)) === name && !swapped) {
      swapped = true; await fs.promises.rename(own, join(f.root, 'Held own folder'));
      await fs.promises.symlink(outside, own);
    }
    return stat;
  };
  module.syncBuiltinESMExports();
  try { await assert.rejects(restarted.create({ ...request(), title: 'Another fixture' }, 'learner')); }
  finally { fs.promises.lstat = original; module.syncBuiltinESMExports(); }
  assert.equal(swapped, true); assert.equal(await readFile(join(outside, name), 'utf8'), 'Outside fabricated bytes');
});
test('an unrelated creation does not scan documents for historical records', async t => {
  const f = await fixture(t), req = request(); await f.store.create(req, 'learner');
  const template = await load(record(f, 'created', req.operationId));
  for (let index = 0; index < 30; index++) { const id = randomUUID(); await writeFile(record(f, 'created', id), JSON.stringify({ ...template, operationId: id })); }
  const restarted = await f.connect(), fs = await import('node:fs'), module = await import('node:module'), original = fs.promises.open;
  let documentReads = 0;
  fs.promises.open = async (path, ...args) => { if (String(path).endsWith('.md') && args[0] === fs.constants.O_RDONLY + fs.constants.O_NOFOLLOW + fs.constants.O_NONBLOCK) documentReads++; return original(path, ...args); };
  module.syncBuiltinESMExports();
  try { await restarted.create({ ...request(), title: 'Another fixture' }, 'learner'); }
  finally { fs.promises.open = original; module.syncBuiltinESMExports(); }
  assert.equal(documentReads, 0, 'unrelated records must not cause a document scan');
});
test('the inbox store never judges native records in the shared journal', async t => {
  const f = await fixture(t), req = request(), made = await f.store.create(req, 'learner');
  const commit = { target: made.target, operationId: randomUUID(), expectedRevision: made.revision,
    changes: { blocks: [{ id: (await f.store.read(made.target, 'learner')).blocks[0].id, text: 'Changed fabricated passage.\n' }] } };
  const saved = await f.store.commit(commit, 'learner');
  const paths = [record(f, 'created', req.operationId), record(f, 'journal', commit.operationId)];
  const before = await Promise.all(paths.map(path => readFile(path)));
  const own = await f.connect(), inbox = await OwnWorkStore.connectFolder(f.root, 'Osorterat', f.ref);
  const reads = new WorkspaceRead('fixture', async () => ({ path: f.root, ref: f.ref }));
  const add = new MaterialAdd({ instance: 'fixture', workspace: f.ref, under: workspaceReadRef('Osorterat'), store: async () => inbox, reads });
  assert.equal((await add.add({ operationId: randomUUID(), under: workspaceReadRef('Osorterat'), name: 'Fixture.txt', mediaType: 'text/plain', content: '' })).ok, true);
  assert.deepEqual(await own.commit(commit, 'learner'), saved);
  assert.equal((await own.create(req, 'learner')).revision, made.revision);
  assert.deepEqual(await Promise.all(paths.map(path => readFile(path))), before);
});

test('ordinary neighbours do not prevent proof of native deletion', async t => {
  const f = await fixture(t), req = request(), made = await f.store.create(req, 'learner');
  await rm(join(f.root, f.own, made.name));
  for (const [name, bytes] of [['Note.md', 'A fabricated note.'], ['Properties.md', '---\ntitle: Ordinary\n---\nNote.'],
    ['Fixture.pdf', '%PDF-1.4\nFabricated fixture'], ['Large.bin', Buffer.alloc(300000)]]) await writeFile(join(f.root, f.own, name), bytes);
  await mkdir(join(f.root, f.own, 'Subfolder'));
  await assert.rejects((await f.connect()).create(req, 'learner'), { code: 'NOT_FOUND', effect: 'none' });
  assert.deepEqual(await load(record(f, 'created', req.operationId)), tombstone(req.operationId));
});

test('duplicate identities refuse only their matching target', async t => {
  const f = await fixture(t), req = request(), made = await f.store.create(req, 'learner');
  await writeFile(join(f.root, f.own, 'Copy.md'), await readFile(join(f.root, f.own, made.name)));
  const restarted = await f.connect(), otherRequest = { ...request(), title: 'Unrelated fixture' }, other = await restarted.create(otherRequest, 'learner');
  assert.equal((await restarted.commit({ target: other.target, operationId: randomUUID(), expectedRevision: other.revision,
    changes: { properties: { set: { title: 'Unrelated edit' } } } }, 'learner')).state, 'confirmed');
  await assert.rejects(restarted.create(req, 'learner'), { code: 'DUPLICATE_IDENTITY' });
  await rm(join(f.root, f.own, other.name));
  await assert.rejects(restarted.create(otherRequest, 'learner'), { code: 'NOT_FOUND' });
});

for (const bytes of ['---\nsek: [broken\n', '---\nsek: {}\n---\n', '---\n"sek": [broken\n', '---\n[broken\nsek: {}\n---\n']) test(`prepared create with corrupt service mapping remains unreadable: ${JSON.stringify(bytes)}`, async t => {
  const f = await fixture(t, phase => { if (phase === 'after_create_published') throw Error('Injected fault'); }), req = request();
  await assert.rejects(f.store.create(req, 'learner'));
  const path = record(f, 'created', req.operationId), before = await readFile(path), entry = await load(path);
  await writeFile(join(f.root, f.own, entry.name), bytes);
  await assert.rejects((await f.connect()).create(req, 'learner'), { code: 'UNREADABLE_DOCUMENT' });
  assert.deepEqual(await readFile(path), before);
});

test('Windows temporary cleanup separates path and handle identities', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t), fs = await import('node:fs'), module = await import('node:module');
  await f.store.create(request(), 'learner');
  const material = join(f.root, '_system/own-work/material'); await mkdir(material);
  const paths = [join(f.root, f.own, '.replacement-' + randomUUID()),
    join(f.root, f.own, publicationName('Fixture.md', randomUUID())),
    join(material, randomUUID() + '.json.pending-' + randomUUID())];
  for (const path of paths) await writeFile(path, 'Fabricated interrupted text');
  const release = await f.store.lock();
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform'), inspect = fs.promises.lstat;
  fs.promises.lstat = async (...args) => {
    const stat = await inspect(...args);
    stat.dev += typeof stat.dev === 'bigint' ? 9007199254740993n : 1000;
    return stat;
  };
  Object.defineProperty(process, 'platform', { ...descriptor, value: 'win32' }); module.syncBuiltinESMExports();
  try { await (await f.connect()).cleanTemporaries(); }
  finally {
    fs.promises.lstat = inspect; module.syncBuiltinESMExports();
    Object.defineProperty(process, 'platform', descriptor); await release();
  }
  for (const path of paths) await assert.rejects(readFile(path), { code: 'ENOENT' });
});

for (const mode of ['normal', 'hardlink', 'read-error', 'unlink-error']) test(`service temporary cleanup is best effort under the lock: ${mode}`, async t => {
  const f = await fixture(t); await f.store.create(request(), 'learner');
  const material = join(f.root, '_system/own-work/material'); await mkdir(material);
  const own = join(f.root, f.own), journal = join(f.root, '_system/own-work/journal'), created = join(f.root, '_system/own-work/created');
  const temporaries = [join(own, '.replacement-' + randomUUID()), join(own, publicationName('Fixture.md', randomUUID())),
    join(journal, '.pending-' + randomUUID()), join(created, '.pending-' + randomUUID()),
    join(material, randomUUID() + '.json.pending-' + randomUUID())];
  const ordinary = [join(own, '.note'), join(journal, '.keep'), join(created, '.keep'), join(material, '.keep')];
  for (const path of [...temporaries, ...ordinary]) await writeFile(path, 'Fabricated temporary content');
  if (mode === 'hardlink') for (const [index, path] of temporaries.entries()) await link(path, join(own, `Retained-${index}.txt`));
  const restarted = await f.connect(), fs = await import('node:fs'), module = await import('node:module');
  const method = mode === 'read-error' ? 'readdir' : 'unlink', original = fs.promises[method];
  let injected = 0;
  if (mode.endsWith('error')) {
    fs.promises[method] = async (path, ...args) => {
      if (mode === 'read-error' ? String(path) === own && injected === 0 : temporaries.some(temporary => basename(temporary) === basename(String(path)))) {
        injected++; throw Object.assign(Error('Injected cleanup failure'), { code: 'EACCES' });
      }
      return original(path, ...args);
    };
    module.syncBuiltinESMExports();
  }
  try { assert.equal((await restarted.create({ ...request(), title: 'Another fixture' }, 'learner')).state, 'confirmed'); }
  finally { fs.promises[method] = original; module.syncBuiltinESMExports(); }
  if (mode.endsWith('error')) assert.ok(injected > 0, 'the cleanup failure hook must run');
  if (mode === 'read-error') assert.equal(injected, 1, 'only the cleanup read fails; name-collision checks must still work');
  for (const path of ordinary) assert.equal(await readFile(path, 'utf8'), 'Fabricated temporary content');
  for (const path of temporaries) {
    if (mode === 'normal') await assert.rejects(readFile(path), { code: 'ENOENT' });
    else if (mode !== 'read-error' || dirname(path) === own) assert.equal(await readFile(path, 'utf8'), 'Fabricated temporary content');
  }
});

test('directory pins preserve inodes beyond the safe integer range', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t), fs = await import('node:fs'), module = await import('node:module'), original = fs.promises.lstat, opener = fs.promises.open;
  let inode = 9007199254740993n;
  fs.promises.lstat = async (path, options) => {
    const stat = await original(path, options);
    if ([f.root, join(f.root, f.own)].includes(String(path))) stat.ino = options?.bigint ? inode : Number(inode);
    return stat;
  };
  fs.promises.open = async (path, ...args) => {
    const handle = await opener(path, ...args);
    if ([f.root, join(f.root, f.own)].includes(String(path))) {
      const inspect = handle.stat.bind(handle);
      handle.stat = async options => {
        const stat = await inspect(options); stat.ino = options?.bigint ? inode : Number(inode); return stat;
      };
    }
    return handle;
  };
  module.syncBuiltinESMExports();
  try {
    const restarted = await f.connect(), req = request();
    assert.equal((await restarted.create(req, 'learner')).state, 'confirmed');
    assert.equal((await restarted.create(req, 'learner')).state, 'confirmed');
    inode++;
    await assert.rejects(restarted.create(req, 'learner'), { code: 'WORKSPACE_BINDING_CHANGED' });
  } finally { fs.promises.lstat = original; fs.promises.open = opener; module.syncBuiltinESMExports(); }
});

for (const kind of ['journal', 'created', 'material']) test(`unremovable temporary entries do not gate ${kind} writes or count as records`, async t => {
  const f = await fixture(t), made = await f.store.create(request(), 'learner');
  const directory = join(f.root, '_system/own-work', kind); await mkdir(directory, { recursive: true });
  const name = kind === 'material' ? randomUUID() + '.json.pending-' + randomUUID() : '.pending-' + randomUUID();
  await mkdir(join(directory, name));
  const fs = await import('node:fs'), module = await import('node:module'), original = fs.promises.lstat;
  const unreadable = kind === 'material' ? randomUUID() + '.json.pending-' + randomUUID() : '.pending-' + randomUUID();
  await writeFile(join(directory, unreadable), 'Fabricated inaccessible temporary');
  const restarted = await f.connect();
  fs.promises.lstat = async (path, ...args) => {
    if (String(path) === join(directory, unreadable)) throw Object.assign(Error('Injected temporary stat failure'), { code: 'EACCES' });
    return original(path, ...args);
  };
  module.syncBuiltinESMExports();
  try {
    if (kind === 'journal') assert.equal((await restarted.commit({ target: made.target, operationId: randomUUID(), expectedRevision: made.revision,
      changes: { properties: { set: { title: 'Another fixture' } } } }, 'learner')).state, 'confirmed');
    else if (kind === 'created') assert.equal((await restarted.create({ ...request(), title: 'Another fixture' }, 'learner')).state, 'confirmed');
    else {
      const reads = new WorkspaceRead('fixture', async () => ({ path: f.root, ref: f.ref }));
      const add = new MaterialAdd({ instance: 'fixture', workspace: f.ref, under: workspaceReadRef(f.own), store: async () => restarted, reads });
      assert.equal((await add.add({ operationId: randomUUID(), under: workspaceReadRef(f.own), name: 'Fixture.txt', mediaType: 'text/plain', content: '' })).ok, true);
    }
  } finally { fs.promises.lstat = original; module.syncBuiltinESMExports(); }
});

for (const renamed of ['Renamed.pdf', 'Renamed.bin', 'Large.bin']) test(`native mapping survives a different extension: ${renamed}`, async t => {
  const f = await fixture(t), req = request(), made = await f.store.create(req, 'learner');
  const journal = record(f, 'created', req.operationId), before = await readFile(journal);
  const target = join(f.root, f.own, renamed);
  await rename(join(f.root, f.own, made.name), target);
  if (renamed === 'Large.bin') await writeFile(target, Buffer.concat([await readFile(target), Buffer.alloc(300000)]));
  const restarted = await f.connect();
  if (renamed === 'Large.bin') await assert.rejects(restarted.create(req, 'learner'), { code: 'UNREADABLE_DOCUMENT' });
  else assert.equal((await restarted.create(req, 'learner')).state, 'confirmed');
  assert.deepEqual(await readFile(journal), before);
});

test('a symlink candidate seen after the path check remains uncertain', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t), req = request(), made = await f.store.create(req, 'learner');
  const target = join(f.root, f.own, made.name), journal = record(f, 'created', req.operationId), before = await readFile(journal);
  await rm(target); await writeFile(target, 'Fabricated neighbour');
  const fs = await import('node:fs'), module = await import('node:module'), original = fs.promises.lstat;
  let inspections = 0;
  fs.promises.lstat = async (path, ...args) => {
    const stat = await original(path, ...args);
    if (String(path) === target && ++inspections === 2) {
      stat.isFile = () => false; stat.isSymbolicLink = () => true;
    }
    return stat;
  };
  module.syncBuiltinESMExports();
  try { await assert.rejects(f.store.create(req, 'learner'), { code: 'UNREADABLE_DOCUMENT' }); }
  finally { fs.promises.lstat = original; module.syncBuiltinESMExports(); }
  assert.deepEqual(await readFile(journal), before);
});
