import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { WorkspaceInit } from '../dist/init-workspace.js';
import { Workspace } from '../dist/workspace.js';
import { OwnWorkStore } from '../dist/own-work-store.js';
import { MaterialAdd } from '../dist/material-add.js';
import { WorkspaceRead, workspaceReadRef } from '../dist/workspace-read.js';
import { logFixture } from './log-fixture.mjs';
import { snapshot, snapshotWithoutCallLog } from './helpers.mjs';
import { inspectStudyFolder } from '../dist/older-study-folder.js';

const releaseVersion = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version;

for (const version of ['0.0.9', '0.0.10']) test(`a current-code folder labelled ${version} retains its marker, files and format-2 receipts after reconnecting`, async t => {
  const f = await logFixture(t, { version }), made = await f.initialise();
  const request = { operationId: randomUUID(), title: 'Fabricated earlier work', text: 'Fabricated earlier passage.\n' };
  const created = await f.call('own_work_create', request);
  assert.equal(created.state, 'confirmed');
  const imported = { operationId: randomUUID(), under: workspaceReadRef('Osorterat'), name: 'Earlier.txt', mediaType: 'text/plain', content: Buffer.from('Fabricated earlier import.').toString('base64') };
  const added = await f.call('material_add_sek', imported);
  assert.equal(added.ok, true);
  const before = await snapshotWithoutCallLog(f.root);
  const init = await WorkspaceInit.configure(process.cwd(), f.allowed, releaseVersion, { stateDir: f.init.config.stateDir });
  assert.equal((await init.run({ location: f.root })).alreadyInitialised, true);
  const check = await Workspace.configure(f.allowed, init.config.layout, path => init.describe(path));
  await check.bind(f.root, made.workspace.ref);
  assert.equal((await check.check()).binding, 'bound');
  assert.equal((await check.check()).layout, 'current');
  const store = await OwnWorkStore.connectFolder(f.root, 'Eget material', made.workspace.ref);
  assert.equal((await store.create(request, 'learner')).revision, created.revision);
  assert.equal((await store.read(created.target, 'learner')).blocks[0].text, request.text);
  assert.equal((await f.call('file_read_sek', { ref: added.receipt.ref })).content, 'Fabricated earlier import.');
  assert.deepEqual((await f.call('operation_lookup_sek', { operationId: imported.operationId })).receipt, added.receipt);
  assert.equal((await f.call('sekundanten_start')).tools.own_work, 'available');
  assert.equal(JSON.parse(await readFile(join(f.root, '.sekundanten.json'))).version, version);
  assert.deepEqual(await snapshotWithoutCallLog(f.root), before);
  assert.equal((await store.create({ ...request, operationId: randomUUID(), title: 'Fabricated new work' }, 'learner')).state, 'confirmed');
  const listing = await f.call('workspace_tree_sek', { under: workspaceReadRef('Eget material') });
  assert.equal(listing.ok, true); assert.equal(listing.entries.length, 2);
});

test('start and own-work describe reuse the bound workspace judgement without reopening private save records', async t => {
  const f = await logFixture(t), made = await f.initialise();
  assert.equal((await f.call('own_work_create', { operationId: randomUUID(), title: 'Fabricated work', text: 'Fabricated passage.' })).state, 'confirmed');
  await inspectStudyFolder(f.root, made.workspace.ref);
  const original = fs.promises.open;
  let recordReads = 0;
  fs.promises.open = async (path, ...args) => {
    if (String(path).includes('own-work') && String(path).endsWith('.json')) recordReads++;
    return original(path, ...args);
  };
  syncBuiltinESMExports();
  try {
    const reply = await f.call('sekundanten_start');
    assert.equal(reply.tools.own_work, 'available');
    assert.equal(JSON.stringify(reply).includes('Fabricated passage.'), false);
    assert.equal((await f.call('own_work_describe')).capabilities.create, true);
    assert.equal((await f.call('sekundanten_start')).tools.own_work, 'available');
  }
  finally { fs.promises.open = original; syncBuiltinESMExports(); }
  assert.equal(recordReads, 0);
});


test('real 0.0.10 files stay protected and new saves work without granting unbound history', async t => {
  const historical = JSON.parse(await readFile(new URL('./fixtures/workspace-010.json', import.meta.url), 'utf8'));
  assert.equal(historical.source.commit, 'fd656b2');
  const f = await logFixture(t); await f.initialise(); await f.server.close();
  // The scaffold supplies unchanged installed templates; the historical marker, reservation,
  // saved text, imported bytes and both operation records come from the 0.0.10 build.
  for (const [path, content] of Object.entries(historical.files)) {
    await mkdir(join(f.root, path, '..'), { recursive: true });
    await writeFile(join(f.root, path), content);
  }
  const before = await snapshotWithoutCallLog(f.root);
  const init = await WorkspaceInit.configure(process.cwd(), f.allowed, releaseVersion, { stateDir: f.init.config.stateDir });
  assert.equal((await init.run({ location: f.root })).alreadyInitialised, true);
  const check = await Workspace.configure(f.allowed, init.config.layout, path => init.describe(path));
  await check.bind(f.root, historical.workspace);
  assert.equal((await check.check()).layout, 'current');
  const store = await OwnWorkStore.connectFolder(f.root, 'Eget material', historical.workspace);
  await assert.rejects(store.create(historical.request, 'learner'), { code: 'NOT_FOUND', effect: 'none' });
  const readOlder = await store.read(historical.created.target, 'learner');
  assert.equal(readOlder.format, 'older'); assert.equal(readOlder.editable, false);
  assert.equal(readOlder.body, '\nFabricated earlier passage.\n'); assert.equal(readOlder.revision, null);
  const listed = await store.list(historical.workspace.slice(10), 'learner');
  const older = listed.documents.find(item => item.name === 'Fabricated earlier work.md');
  assert.equal(older.editable, false); assert.equal(older.format, 'older');
  assert.deepEqual(older.target, historical.created.target);
  assert.match(listed.personTexts.en, /saved in an older version/);
  const reads = new WorkspaceRead('fabricated-011', async () => ({ path: f.root, ref: historical.workspace }));
  assert.equal((await reads.read({ ref: historical.added.receipt.ref })).content, 'Fabricated earlier import.');
  const importStore = await OwnWorkStore.connectFolder(f.root, 'Osorterat', historical.workspace);
  const add = new MaterialAdd({ instance: 'fabricated-011', workspace: historical.workspace,
    under: historical.imported.under, store: async () => importStore, reads, now: () => Date.parse(historical.added.receipt.at) + 1 });
  for (const reply of [await add.lookup({ operationId: historical.imported.operationId }), await add.add(historical.imported)]) {
    assert.equal(reply.code, 'NOT_FOUND'); assert.equal(reply.effect, 'none'); assert.equal(reply.receipt, undefined);
  }
  assert.deepEqual(await snapshotWithoutCallLog(f.root), before);
  assert.equal((await store.create({ ...historical.request, operationId: randomUUID() }, 'learner')).state, 'confirmed');
});

test('an older folder stays readable and unchanged; hand-copied files work beside new saves in a fresh folder', async t => {
  const old = await logFixture(t, { version: '0.0.8' }), made = await old.initialise();
  const request = { operationId: randomUUID(), title: 'Earlier', text: 'Fabricated earlier passage.\n' };
  const saved = await old.call('own_work_create', request);
  const document = join(old.root, 'Eget material/Earlier.md'), bytes = await readFile(document);
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
  const imported = { operationId: randomUUID(), under: workspaceReadRef('Osorterat'), name: 'Earlier.png', mediaType: 'image/png', content: image.toString('base64') };
  const added = await old.call('material_add_sek', imported);
  assert.equal(added.ok, true);
  await old.server.close(); // Drain the set-up calls before the unchanged-folder snapshot.
  // Fabricated pre-0.0.9 shapes: unversioned creation records retained the full
  // document; material records used format 1. No historical learner data is used.
  const creation = join(old.root, '_system/own-work/created', request.operationId + '.json');
  const current = JSON.parse(await readFile(creation));
  await writeFile(creation, JSON.stringify(Object.fromEntries([
    ...['state', 'operationId', 'actor', 'requestDigest', 'target', 'name', 'revision'].map(key => [key, current[key]]),
    ['bytes', bytes.toString('base64')],
  ])));
  const material = join(old.root, '_system/own-work/material', imported.operationId + '.json');
  const record = JSON.parse(await readFile(material));
  const { caller: _caller, ...earlier } = record;
  await writeFile(material, JSON.stringify({ ...earlier, format: 1 }));
  // The fabricated replacement becomes visible at the next bounded refresh, not on every call.
  const clock = Date.now;
  try { Date.now = () => clock() + 61_000; await inspectStudyFolder(old.root, made.workspace.ref); }
  finally { Date.now = clock; }
  const before = await snapshot(old.root);
  const init = await WorkspaceInit.configure(process.cwd(), old.allowed, releaseVersion, { stateDir: old.init.config.stateDir });
  const refused = await init.run({ location: old.root });
  assert.equal(refused.ok, false); assert.equal(refused.code, 'UNREADABLE_OPERATION');
  assert.match(refused.personTexts.en, /older version.*new study folder.*copy your files/);
  const check = await Workspace.configure(old.allowed, init.config.layout, path => init.describe(path));
  await check.bind(old.root, made.workspace.ref);
  assert.equal((await check.check()).binding, 'bound');
  const reads = new WorkspaceRead('fabricated-upgrade', async () => ({ path: old.root, ref: made.workspace.ref }));
  for (const [path, content] of [['Eget material/Earlier.md', bytes], ['Osorterat/Earlier.png', image]]) {
    const tree = await reads.tree({ under: workspaceReadRef(path.split('/')[0]) });
    assert.equal(tree.ok, true); assert.equal(tree.warning.code, 'UNREADABLE_OPERATION');
    assert.match(tree.warning.personTexts.en, /older version.*new study folder.*copy your files/);
    assert.match(tree.warning.personTexts.sv, /äldre version.*ny studiemapp.*kopiera över/);
    assert.ok(tree.entries.some(entry => entry.ref === workspaceReadRef(path)));
    const read = await reads.read({ ref: workspaceReadRef(path) });
    assert.equal(read.ok, true); assert.equal(read.warning.code, 'UNREADABLE_OPERATION');
    assert.deepEqual(read.warning.personTexts, tree.warning.personTexts);
    assert.match(read.warning.personTexts.en, /No files were changed/);
    assert.doesNotMatch(read.warning.personTexts.en, /Nothing was saved/);
    assert.equal(read.encoding, 'base64');
    assert.deepEqual(Buffer.from(read.content, 'base64'), content);
  }
  const store = await OwnWorkStore.connectFolder(old.root, 'Eget material', made.workspace.ref);
  await assert.rejects(store.create({ ...request, operationId: randomUUID() }, 'learner'), { code: 'UNREADABLE_OPERATION', effect: 'none' });
  assert.deepEqual(await snapshot(old.root), before);

  const fresh = await logFixture(t); await fresh.initialise();
  const events = join(fresh.root, '_system/logs/events.jsonl'), initialEvents = await readFile(events, 'utf8');
  for (const folder of ['Eget material', 'Osorterat']) {
    await copyFile(document, join(fresh.root, folder, 'Earlier.md'));
    await copyFile(join(old.root, 'Osorterat/Earlier.png'), join(fresh.root, folder, 'Earlier.png'));
    const tree = await fresh.call('workspace_tree_sek', { under: workspaceReadRef(folder) });
    assert.equal(tree.ok, true); assert.equal(tree.warning, undefined);
    assert.deepEqual(tree.entries.map(entry => entry.name).sort(), ['Earlier.md', 'Earlier.png']);
    for (const [name, expected] of [['Earlier.md', bytes], ['Earlier.png', image]]) {
      const read = await fresh.call('file_read_sek', { ref: workspaceReadRef(`${folder}/${name}`) });
      assert.equal(read.ok, true); assert.equal(read.warning, undefined);
      assert.deepEqual(Buffer.from(read.content, read.encoding === 'base64' ? 'base64' : 'utf8'), expected);
    }
    assert.deepEqual(await readFile(join(fresh.root, folder, 'Earlier.md')), bytes, 'the complete Markdown header is retained');
  }
  assert.equal(await readFile(events, 'utf8'), initialEvents, 'hand copying and reading add no event line');
  assert.equal((await fresh.call('operation_lookup_sek', { operationId: request.operationId })).code, 'NOT_FOUND');
  assert.equal((await fresh.call('operation_lookup_sek', { operationId: imported.operationId })).code, 'NOT_FOUND');
  const next = { ...request, operationId: randomUUID() };
  const created = await fresh.call('own_work_create', next);
  assert.equal(created.state, 'confirmed'); assert.equal(created.name, 'Earlier 2.md');
  assert.equal((await fresh.call('own_work_read', { target: created.target })).document.blocks[0].text, request.text);
  const lines = (await readFile(events, 'utf8')).slice(initialEvents.length).trim().split('\n').map(JSON.parse);
  assert.equal(lines.length, 1); assert.equal(lines[0].operationId, next.operationId);
  assert.deepEqual(await readdir(join(fresh.root, '_system/own-work/created')), [next.operationId + '.json']);
  assert.deepEqual(await snapshot(old.root), before);
});

test('earlier creation records do not prevent a fresh commit to an existing document', async t => {
  const old = await logFixture(t, { version: '0.0.8' }), made = await old.initialise();
  const request = { operationId: randomUUID(), title: 'Earlier editable', text: 'Fabricated earlier text.\n' };
  const saved = await old.call('own_work_create', request); await old.server.close();
  const path = join(old.root, '_system/own-work/created', request.operationId + '.json');
  const record = JSON.parse(await readFile(path)); await writeFile(path, JSON.stringify({ ...record, format: 1 }));
  const store = await OwnWorkStore.connectFolder(old.root, 'Eget material', made.workspace.ref);
  const answer = await store.commit({ target: saved.target, operationId: randomUUID(), expectedRevision: saved.revision,
    changes: { properties: { set: { title: 'A fresh saved title' } } } }, 'learner');
  assert.equal(answer.state, 'confirmed');
  assert.equal((await store.read(saved.target, 'learner')).properties.title, 'A fresh saved title');
  assert.deepEqual(JSON.parse(await readFile(path)), { ...record, format: 1 });
});
