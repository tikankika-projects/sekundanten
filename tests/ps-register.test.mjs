import { testTime } from './time.mjs';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { parse } from 'yaml';
import { validRegister, registerConsistent } from '../vendor/ps-metadata-001/metadata.mjs';
import { logFixture } from './log-fixture.mjs';
import { rows, snapshotWithoutCallLog } from './helpers.mjs';
import { workspaceReadRef } from '../dist/workspace-read.js';
import { createOwnDocument } from '../dist/own-work-document.js';
import { rebuildRegister } from '../dist/register-rebuild.js';
import { setTimeout as pause } from 'node:timers/promises';

const json = async path => JSON.parse(await readFile(path, 'utf8'));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const register = f => json(join(f.root, '_system/ps-register.json'));
const block = bytes => parse(bytes.toString().replace(/^---\r?\n/, '').split(/^---(?:\r?\n|$)/m)[0]).ps;
const save = (f, fields = {}) => f.call('own_work_create', { operationId: randomUUID(), title: 'Fabricated trigger', text: 'Constructed tracked text.\n', ...fields });
async function course(f, workspaceRef, name) {
  const req = { workspaceRef, name, operationId: randomUUID() }, question = await f.call('init_course', req);
  const made = await f.call('init_course', { ...req, confirm: question.confirmation.token }); assert.equal(made.ok, true); return made.course.folder;
}
async function check(f, value) {
  const manifests = {}, files = {};
  for (const row of value) {
    const bytes = await readFile(join(f.root, row.path));
    if (row.manifest) {
      const courseRoot = row.unit ? row.path.split('/').slice(0, 2).join('/') : '';
      const manifest = await json(join(f.root, courseRoot, '_system/ps-manifest.json')); manifests[manifest.id] = manifest;
      files[row.path] = bytes;
    } else files[row.path] = { bytes, block: row.kind === 'own_work' ? block(bytes) : row.kind === 'course' ? JSON.parse(bytes).ps : (await json(join(f.root, row.path + '.ps.json'))).ps };
  }
  assert.equal(validRegister(value, { manifests }).valid, true, JSON.stringify(validRegister(value, { manifests })));
  assert.equal(registerConsistent(value, files).valid, true, JSON.stringify(registerConsistent(value, files)));
  assert.deepEqual(value.map(row => row.path), [...value.map(row => row.path)].sort());
  for (const row of value) assert.deepEqual(Object.keys(row).sort(), ['id', 'path', 'kind', 'revision', 'origin', 'actor', 'changed', 'unit', 'manifest'].sort());
}

test('confirmed real tools derive the nine-column register across two courses, own work, imports and method copies', async t => {
  const f = await logFixture(t), setup = await f.initialise();
  let value = await register(f); assert.equal(value.length, 38); await check(f, value);
  const first = await course(f, setup.workspace.ref, 'Fabricated first course'), second = await course(f, setup.workspace.ref, 'Fabricated second course');
  await save(f, { title: 'Fabricated own note' });
  for (const selected of [first, second]) await save(f, { course: selected, folder: 'notes' });
  const req = { operationId: randomUUID(), under: workspaceReadRef('Osorterat'), name: 'Constructed.bin', mediaType: 'application/octet-stream', content: Buffer.from([0, 255, 128]).toString('base64') };
  assert.equal((await f.call('material_add_sek', req)).receipt.outcome, 'confirmed');
  await writeFile(join(f.root, 'Eget material/Old.md'), '---\nsek: {format: 1}\n---\nConstructed older file.\n');
  await save(f, { title: 'Fabricated final trigger' });
  value = await register(f); await check(f, value); assert.equal(value.length, 117);
  assert.equal(value.filter(row => row.kind === 'own_work').length, 4); assert.equal(value.filter(row => row.kind === 'import').length, 1);
  assert.equal(value.filter(row => row.kind === 'course').length, 2); assert.equal(value.filter(row => row.kind === 'sekundanten-method').length, 110);
  assert.equal(value.some(row => /Old.md|ps-manifest|\.ps\.json/.test(row.path)), false);
  for (const selected of [first, second]) {
    const unit = (await json(join(f.root, selected, '_system/kurs.json'))).ps.id;
    assert.ok(value.filter(row => row.path.startsWith(selected + '/')).every(row => row.unit === unit));
  }
  const before = await snapshotWithoutCallLog(f.root);
  await f.call('own_work_list', { workspaceId: setup.workspace.ref });
  await f.call('workspace_tree_sek', { under: workspaceReadRef('Osorterat') });
  await f.call('file_read_sek', { ref: workspaceReadRef('Osorterat/Constructed.bin') });
  assert.deepEqual(await snapshotWithoutCallLog(f.root), before, 'Read flows change only their declared call log');
  assert.equal((await f.call('file_read_sek', { ref: workspaceReadRef('_system/ps-register.json') })).ok, false);
});

test('hand edits become direct only at a later save, keep one observation, and leave the authored files untouched', async t => {
  const f = await logFixture(t), setup = await f.initialise(), selected = await course(f, setup.workspace.ref, 'Fabricated direct course');
  const rootText = await save(f, { title: 'Fabricated observed own text' }), courseText = await save(f, { course: selected, folder: 'notes' });
  const paths = [rootText.folder + '/' + rootText.name, courseText.folder + '/' + courseText.name, 'mallar/foundation.md'];
  const original = await register(f), altered = new Map();
  for (const path of paths) {
    const bytes = Buffer.from((await readFile(join(f.root, path), 'utf8')).replace('Constructed tracked text.', 'Constructed hand edit.') + (path.startsWith('mallar/') ? '\nConstructed hand edit.\n' : ''));
    await writeFile(join(f.root, path), bytes); altered.set(path, bytes);
  }
  const rootEvents = await rows(join(f.root, '_system/logs/events.jsonl')), courseEvents = await rows(join(f.root, selected, '_system/logs/events.jsonl'));
  const read = await f.call('own_work_read', { target: rootText.target }); assert.equal(read.document.blocks[0].stated, 'unknown');
  await f.call('workspace_tree_sek', { under: workspaceReadRef('mallar') });
  assert.deepEqual(await register(f), original); assert.deepEqual(await rows(join(f.root, '_system/logs/events.jsonl')), rootEvents);
  await save(f, { title: 'Fabricated unrelated save' });
  const changed = await register(f); await check(f, changed);
  for (const path of paths) {
    const row = changed.find(row => row.path === path); assert.equal(row.origin, 'unknown'); assert.equal(row.changed.operation, 'direct');
    assert.equal(row.revision, hash(altered.get(path))); assert.deepEqual(await readFile(join(f.root, path)), altered.get(path));
  }
  const studyDirect = (await rows(join(f.root, '_system/logs/events.jsonl'))).filter(row => row.kind === 'direct');
  const unitDirect = (await rows(join(f.root, selected, '_system/logs/events.jsonl'))).filter(row => row.kind === 'direct');
  assert.deepEqual(studyDirect.map(row => row.path).sort(), [paths[0], paths[2]].sort()); assert.deepEqual(unitDirect.map(row => row.path), [paths[1]]);
  for (const row of [...studyDirect, ...unitDirect]) { assert.equal(row.operationId, null); assert.equal(row.origin, 'unknown'); }
  const retained = await readFile(join(f.root, '_system/ps-register.json'));
  const replay = await f.call('own_work_create', { operationId: rootText.operationId, title: 'Fabricated observed own text', text: 'Constructed tracked text.\n' });
  assert.equal(replay.state, 'confirmed'); assert.deepEqual(await readFile(join(f.root, '_system/ps-register.json')), retained,
    'A historical confirmation is not a new file write and must not clear a direct row');
  await writeFile(join(f.root, paths[0]), (await readFile(join(f.root, paths[0]), 'utf8')).replace('Constructed hand edit.', 'Constructed further hand edit.'));
  await save(f, { title: 'Fabricated second unrelated save' });
  assert.equal((await rows(join(f.root, '_system/logs/events.jsonl'))).filter(row => row.kind === 'direct').length, 2);
  const current = (await f.call('own_work_read', { target: rootText.target })).document;
  const operationId = randomUUID(), commit = await f.call('own_work_commit', { target: rootText.target, operationId, expectedRevision: current.revision,
    changes: { blocks: [{ id: current.blocks[0].id, text: current.blocks[0].text, stated: 'learner' }] } });
  assert.equal(commit.state, 'confirmed'); assert.equal((await register(f)).find(row => row.path === paths[0]).changed.operation, operationId);
  assert.equal((await rows(join(f.root, '_system/logs/events.jsonl'))).filter(row => row.kind === 'direct').length, 2);
  assert.equal((await rows(join(f.root, selected, '_system/logs/events.jsonl'))).filter(row => row.kind === 'direct').length, 1);
  const stable = await readFile(join(f.root, '_system/ps-register.json'));
  assert.equal(await rebuildRegister(f.check.logDestination(), [], { route: 'client', client: 'stdio' }), 'complete');
  assert.deepEqual(await readFile(join(f.root, '_system/ps-register.json')), stable, 'Same file inputs and retained observations give byte-stable compact JSON');
  assert.equal(setup.ok, true); assert.equal(courseEvents.length, 2);
});

test('unreadable previous registers suppress direct lines and a missing file simply drops its row', async t => {
  const f = await logFixture(t); await f.initialise(); const saved = await save(f), path = saved.folder + '/' + saved.name;
  await writeFile(join(f.root, '_system/ps-register.json'), 'Constructed damaged register.');
  await writeFile(join(f.root, path), (await readFile(join(f.root, path), 'utf8')).replace('Constructed tracked text.', 'Constructed hand edit.'));
  await save(f, { title: 'Fabricated rebuild after damage' });
  assert.equal((await rows(join(f.root, '_system/logs/events.jsonl'))).some(row => row.kind === 'direct'), false);
  await rm(join(f.root, path)); await save(f, { title: 'Fabricated rebuild after removal' });
  assert.equal((await register(f)).some(row => row.path === path), false);
});

test('a hand-made copy omits every row with that identity without blocking the rest or inventing a direct line', async t => {
  const f = await logFixture(t); await f.initialise(); const saved = await save(f, { title: 'Fabricated copied original' });
  const originalPath = join(f.root, saved.folder, saved.name), original = await readFile(originalPath), copyPath = join(f.root, 'Eget material/Constructed copy.md');
  const copy = Buffer.from(original.toString().replace('Constructed tracked text.', 'Constructed different copy text.')); await writeFile(copyPath, copy);
  const added = await save(f, { title: 'Fabricated save beside copies' }); assert.equal(added.state, 'confirmed');
  const value = await register(f); await check(f, value);
  assert.equal(value.some(row => row.id === saved.target.objectId), false, 'Neither file selects the duplicated document identity');
  assert.ok(value.some(row => row.id === added.target.objectId), 'The rest of the derived register is still written');
  assert.equal((await rows(join(f.root, '_system/logs/events.jsonl'))).some(row => row.kind === 'direct'), false);
  assert.deepEqual(await readFile(originalPath), original); assert.deepEqual(await readFile(copyPath), copy);
  await rm(copyPath); await save(f, { title: 'Fabricated unique identity restored' });
  assert.equal((await register(f)).filter(row => row.id === saved.target.objectId).length, 1);
});

test('register paths use the reader NFC spelling while reading the actual decomposed filename', async t => {
  const f = await logFixture(t); await f.initialise();
  const saved = await save(f, { title: 'Fabricated källtext' }), path = saved.folder + '/' + saved.name;
  await rename(join(f.root, path), join(f.root, path.normalize('NFD')));
  await save(f, { title: 'Fabricated Unicode trigger' });
  const row = (await register(f)).find(row => row.id === saved.target.objectId);
  assert.ok(row, 'The saved text must not disappear from the derived index because of its stored Unicode spelling');
  assert.equal(row.path, path.normalize('NFC'));
  const read = await f.call('file_read_sek', { ref: workspaceReadRef(path) }); assert.equal(read.ok, true);
  assert.equal(row.revision, hash(await readFile(join(f.root, path.normalize('NFD')))));
});

test('the file being saved gets its tool operation without an invented pre-save hand-edit event', async t => {
  const f = await logFixture(t); await f.initialise(); const saved = await save(f), path = saved.folder + '/' + saved.name;
  await writeFile(join(f.root, path), (await readFile(join(f.root, path), 'utf8')).replace('Constructed tracked text.', 'Constructed hand edit before saving.'));
  const document = (await f.call('own_work_read', { target: saved.target })).document, operationId = randomUUID();
  assert.equal((await f.call('own_work_commit', { target: saved.target, operationId, expectedRevision: document.revision,
    changes: { blocks: [{ id: document.blocks[0].id, text: document.blocks[0].text, stated: 'learner' }] } })).state, 'confirmed');
  assert.equal((await register(f)).find(row => row.path === path).changed.operation, operationId);
  assert.equal((await rows(join(f.root, '_system/logs/events.jsonl'))).some(row => row.kind === 'direct'), false);
});

test('a direct course row exposes the accepted raw-block origin disagreement without rewriting her record', async t => {
  const f = await logFixture(t), setup = await f.initialise(), selected = await course(f, setup.workspace.ref, 'Fabricated course record edit');
  const path = selected + '/_system/kurs.json', value = await json(join(f.root, path)); value.fabricatedExtra = true;
  const bytes = Buffer.from(JSON.stringify(value) + '\n'); await writeFile(join(f.root, path), bytes);
  await save(f);
  const row = (await register(f)).find(row => row.path === path);
  assert.equal(row.origin, 'unknown'); assert.equal(row.changed.operation, 'direct'); assert.equal(value.ps.origin, 'system');
  assert.equal(validRegister([row]).valid, true); assert.deepEqual(await readFile(join(f.root, path)), bytes);
  const raw = registerConsistent([row], { [path]: { bytes, block: value.ps } });
  assert.equal(raw.valid, false); assert.deepEqual(raw.blocks, [value.ps.id], 'The unchanged raw block cannot also claim the derived unknown origin');
});

test('a text in an older course without ps still records its direct observation in that course log', async t => {
  const f = await logFixture(t), setup = await f.initialise(), selected = await course(f, setup.workspace.ref, 'Fabricated older course');
  const saved = await save(f, { course: selected, folder: 'notes' }), coursePath = join(f.root, selected, '_system/kurs.json');
  const record = await json(coursePath); delete record.ps; await writeFile(coursePath, JSON.stringify(record));
  await save(f, { title: 'Fabricated older-course baseline' });
  const path = saved.folder + '/' + saved.name;
  await writeFile(join(f.root, path), (await readFile(join(f.root, path), 'utf8')).replace('Constructed tracked text.', 'Constructed older-course hand edit.'));
  await save(f, { title: 'Fabricated older-course observation' });
  assert.equal((await register(f)).find(row => row.path === path).unit, null);
  const direct = (await rows(join(f.root, selected, '_system/logs/events.jsonl'))).filter(row => row.kind === 'direct');
  assert.equal(direct.length, 1); assert.equal(direct[0].path, path); assert.equal(direct[0].unitRef, null);
  assert.equal((await rows(join(f.root, '_system/logs/events.jsonl'))).some(row => row.kind === 'direct'), false);
});

test('an imported sidecar-shaped JSON file is material itself and cannot mint a row for a neighbouring plain file', async t => {
  const f = await logFixture(t); await f.initialise();
  const ordinary = Buffer.from('Constructed plain authored bytes.\n'); await writeFile(join(f.root, 'Osorterat/Constructed'), ordinary);
  const ps = { id: randomUUID(), origin: 'unknown', actor: 'learner', operation: randomUUID(), updated: '2026-11-05T00:00:00.000Z',
    created: '2026-11-05T00:00:00.000Z', metadata: 1, writer: 'sekundanten 0.0.11', normalisation: 'none' };
  const content = Buffer.from(JSON.stringify({ ps, file: { sha256: hash(ordinary), bytes: ordinary.length } }));
  const saved = await f.call('material_add_sek', { operationId: randomUUID(), under: workspaceReadRef('Osorterat'), name: 'Constructed.ps.json',
    content: content.toString('base64'), mediaType: 'application/json' }); assert.equal(saved.receipt.outcome, 'confirmed');
  const imports = (await register(f)).filter(row => row.kind === 'import');
  assert.deepEqual(imports.map(row => row.path), ['Osorterat/Constructed.ps.json']);
  assert.notEqual(imports[0].id, ps.id); assert.equal(imports[0].revision, hash(content));
});

async function expectRegisterFailure(f) {
  const deadline = Date.now() + testTime(5000);
  for (;;) {
    const calls = await rows(join(f.root, '_system/logs/calls.jsonl'), { completeLinesOnly: true });
    const found = calls.findLast(row => row.tool === 'own_work_create' && /^REGISTER_/.test(row.code ?? ''));
    if (found) { assert.equal(found.outcome, 'ok'); return found.code; }
    assert.ok(Date.now() < deadline, 'The register failure must appear only in the successful call log'); await pause(10);
  }
}

test('an unavailable direct-event log keeps the old register while the file remains saved, then a later save repairs it', async t => {
  const f = await logFixture(t); await f.initialise(); const saved = await save(f), path = saved.folder + '/' + saved.name;
  const old = await readFile(join(f.root, '_system/ps-register.json')), logPath = join(f.root, '_system/logs/events.jsonl'), events = await readFile(logPath);
  await writeFile(join(f.root, path), (await readFile(join(f.root, path), 'utf8')).replace('Constructed tracked text.', 'Constructed hand edit before log failure.'));
  await rm(logPath); await mkdir(logPath);
  const confirmed = await save(f, { title: 'Fabricated save with unavailable event log' }); assert.equal(confirmed.state, 'confirmed');
  assert.deepEqual(await readFile(join(f.root, '_system/ps-register.json')), old); assert.equal(await expectRegisterFailure(f), 'REGISTER_LOG_UNAVAILABLE');
  await rm(logPath, { recursive: true }); await writeFile(logPath, events);
  await save(f, { title: 'Fabricated repaired event log' });
  assert.equal((await register(f)).find(row => row.path === path).changed.operation, 'direct');
  assert.equal((await rows(logPath)).filter(row => row.kind === 'direct').length, 1);
});

test('the 64 MiB hashing bound leaves the old register and the confirmed saved file intact', async t => {
  const f = await logFixture(t); await f.initialise();
  const req = { operationId: randomUUID(), under: workspaceReadRef('Osorterat'), name: 'Constructed.txt', mediaType: 'text/plain', content: Buffer.from('Constructed import.\n').toString('base64') };
  const imported = await f.call('material_add_sek', req); assert.equal(imported.receipt.outcome, 'confirmed');
  const before = await readFile(join(f.root, '_system/ps-register.json'));
  const handle = await open(join(f.root, 'Osorterat', imported.receipt.name), 'r+');
  try { await handle.truncate(64 * 1024 * 1024 + 1); } finally { await handle.close(); }
  const saved = await save(f, { title: 'Fabricated save beyond register budget' }); assert.equal(saved.state, 'confirmed');
  assert.deepEqual(await readFile(join(f.root, '_system/ps-register.json')), before);
  assert.equal(await expectRegisterFailure(f), 'REGISTER_LIMIT');
  assert.equal((await f.call('own_work_read', { target: saved.target })).document.blocks[0].text, 'Constructed tracked text.\n');
});

test('more than 5000 manifest rows are bounded without changing the saved reply', async t => {
  const f = await logFixture(t); await f.initialise();
  const manifestPath = join(f.root, '_system/ps-manifest.json'), manifest = await json(manifestPath), before = await readFile(join(f.root, '_system/ps-register.json'));
  const count = 5001;
  for (let offset = 0; offset < count; offset += 50) await Promise.all(Array.from({ length: Math.min(50, count - offset) }, async (_, index) => {
    const path = `mallar/Constructed-${offset + index}.txt`; await writeFile(join(f.root, path), 'Constructed bounded copy.\n');
    manifest.files.push({ id: randomUUID(), path });
  }));
  await writeFile(manifestPath, JSON.stringify(manifest));
  const saved = await save(f, { title: 'Fabricated save beyond register row limit' }); assert.equal(saved.state, 'confirmed');
  assert.deepEqual(await readFile(join(f.root, '_system/ps-register.json')), before);
  assert.match(await expectRegisterFailure(f), /^REGISTER_(LIMIT|TIMEOUT)$/);
});

test('a fabricated 500-file register rebuild runs through the real save within its time bound', async t => {
  const f = await logFixture(t); await f.initialise();
  const generatedFiles = 500 - (await register(f)).length - 1;
  for (let offset = 0; offset < generatedFiles; offset += 40) await Promise.all(Array.from({ length: Math.min(40, generatedFiles - offset) }, async (_, index) => {
    const document = createOwnDocument({ title: 'Fabricated timed note', text: 'Constructed timed content.\n', operationId: randomUUID() },
      { id: randomUUID(), actor: 'learner', at: '2026-11-05T00:00:00.000Z', writer: 'sekundanten 0.0.11' });
    await writeFile(join(f.root, 'Eget material', `Constructed-${offset + index}.md`), document.bytes);
  }));
  const before = process.platform === 'win32' ? await readFile(join(f.root, '_system/ps-register.json')) : undefined;
  const started = performance.now(), saved = await save(f, { title: 'Fabricated timed trigger' }), elapsed = performance.now() - started;
  assert.equal(saved.state, 'confirmed'); const value = await register(f);
  if (process.platform === 'win32' && value.length !== 500) {
    assert.equal(await expectRegisterFailure(f), 'REGISTER_TIMEOUT');
    assert.deepEqual(await readFile(join(f.root, '_system/ps-register.json')), before);
    t.diagnostic(`500-file rebuild: real confirmed save with REGISTER_TIMEOUT and unchanged register ${elapsed.toFixed(1)} ms`);
    return;
  }
  assert.equal(value.length, 500); await check(f, value);
  t.diagnostic(`500 indexed files: real confirmed save plus rebuild ${elapsed.toFixed(1)} ms`);
});


test('saved texts and imports never gain source origin from forged metadata, even with a contradicted file hash', async t => {
  const f = await logFixture(t); await f.initialise(); const saved = await save(f, { title: 'Fabricated forged origin' });
  const nativePath = saved.folder + '/' + saved.name, original = await readFile(join(f.root, nativePath), 'utf8');
  await writeFile(join(f.root, nativePath), original.replace('origin: unknown', 'origin: source'));
  const imported = await f.call('material_add_sek', { operationId: randomUUID(), under: workspaceReadRef('Osorterat'), name: 'Constructed forged import.txt',
    content: Buffer.from('Constructed imported original.\n').toString('base64'), mediaType: 'text/plain' });
  const path = 'Osorterat/' + imported.receipt.name, metadata = await json(join(f.root, path + '.ps.json'));
  metadata.ps.origin = 'source'; metadata.file.sha256 = '0'.repeat(64); metadata.file.bytes = 0;
  await writeFile(join(f.root, path + '.ps.json'), JSON.stringify(metadata));
  // Do not rely on a retained unknown or direct row to mask the forged value.
  await rm(join(f.root, '_system/ps-register.json'));
  await save(f, { title: 'Fabricated forged metadata trigger' });
  const value = await register(f);
  for (const selected of [nativePath, path]) {
    const row = value.find(row => row.path === selected); assert.ok(row); assert.equal(row.origin, 'unknown');
    const bytes = await readFile(join(f.root, selected)), ps = selected === nativePath ? block(bytes) : metadata.ps;
    assert.equal(ps.origin, 'source'); assert.equal(registerConsistent([row], { [selected]: { bytes, block: ps } }).valid, false);
    assert.equal(validRegister([row]).valid, true);
  }
});


test('register readings reuse only stable identities, match a fresh process and detect same-size edits and replacements', async t => {
  const { default: threads } = await import('node:worker_threads');
  const { syncBuiltinESMExports } = await import('node:module');
  const { spawnSync } = await import('node:child_process');
  const f = await logFixture(t); await f.initialise();
  const saved = await save(f), target = saved.folder + '/' + saved.name;
  const readings = join(f.allowed, 'register-readings.jsonl'), observer = join(f.allowed, 'register-readings.mjs');
  await writeFile(readings, '');
  await writeFile(observer, `import fs from 'node:fs/promises'; import {syncBuiltinESMExports} from 'node:module';
const open=fs.open; fs.open=async(path,...args)=>{if(String(path)===${JSON.stringify(join(f.root, target))})await fs.appendFile(${JSON.stringify(readings)},'read\\n');return open(path,...args);};syncBuiltinESMExports();`);
  const Original = threads.Worker;
  let cachedRegister = false;
  threads.Worker = class extends Original {
    constructor(file, options) {
      const registerWorker = String(file).endsWith('/register-worker.js');
      if (registerWorker && options.workerData.readings.has(join(f.root, '_system/ps-register.json'))) cachedRegister = true;
      super(file, registerWorker ? { ...options, execArgv: ['--import', pathToFileURL(observer).href] } : options);
    }
  };
  syncBuiltinESMExports();
  t.after(() => { threads.Worker = Original; syncBuiltinESMExports(); });
  const rebuild = () => rebuildRegister(f.check.logDestination(), [], { route: 'client', client: 'stdio' });
  const count = async () => (await readFile(readings, 'utf8')).split('read').length - 1;
  const fresh = async () => {
    const before = await readFile(join(f.root, '_system/ps-register.json'));
    const code = `import {rebuildRegister} from ${JSON.stringify(new URL('../dist/register-rebuild.js', import.meta.url).href)};if(await rebuildRegister(${JSON.stringify({ path: f.root })},[],{route:'client',client:'stdio'})!=='complete')process.exitCode=1;`;
    const script = join(f.allowed, 'fresh-register.mjs');
    await writeFile(script, code);
    const result = spawnSync(process.execPath, [script], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(await readFile(join(f.root, '_system/ps-register.json')), before);
  };
  await pause(2200);
  assert.equal(await rebuild(), 'complete');
  const initial = await count();
  assert.equal(await rebuild(), 'complete');
  assert.equal(await count(), initial, 'An unchanged, non-racy file is not reopened');
  assert.equal(cachedRegister, false, 'The replaced register itself is never cloned into a worker readings cache');
  await fresh();
  const original = await readFile(join(f.root, target), 'utf8');
  // Whole-second timestamps round-trip through utimes without introducing an unrelated mtime mismatch.
  const current = await stat(join(f.root, target)), stableTime = new Date(Math.floor(current.mtimeMs / 1000) * 1000);
  await utimes(join(f.root, target), current.atime, stableTime);
  await pause(2200); assert.equal(await rebuild(), 'complete');
  const stable = await stat(join(f.root, target)), beforeRestoredTimes = await count();
  assert.equal(await rebuild(), 'complete');
  assert.equal(await count(), beforeRestoredTimes, 'The timestamp-restoration case starts from a reusable stable reading');
  const restoredTimesEdit = original.replace('Constructed tracked text.', 'Constructed amended text.');
  assert.notEqual(restoredTimesEdit, original); assert.equal(Buffer.byteLength(restoredTimesEdit), stable.size);
  await writeFile(join(f.root, target), restoredTimesEdit);
  await utimes(join(f.root, target), stable.atime, stable.mtime);
  assert.equal((await stat(join(f.root, target))).mtimeMs, stable.mtimeMs);
  await pause(2200);
  assert.equal(await rebuild(), 'complete');
  assert.ok(await count() > beforeRestoredTimes, 'A same-size edit with restored atime/mtime is reread after the racy window');
  const restoredTimesRow = (await register(f)).find(row => row.path === target);
  assert.equal(restoredTimesRow.changed.operation, 'direct'); assert.equal(restoredTimesRow.revision, hash(Buffer.from(restoredTimesEdit)));
  assert.equal((await rows(join(f.root, '_system/logs/events.jsonl'))).filter(row => row.kind === 'direct' && row.path === target).length, 1);
  await fresh();
  await writeFile(join(f.root, target), original.replace('Constructed tracked text.', 'Constructed changed text.'));
  assert.equal(await rebuild(), 'complete');
  const row = (await register(f)).find(row => row.path === target);
  assert.equal(row.changed.operation, 'direct');
  assert.equal(row.revision, hash(await readFile(join(f.root, target))));
  assert.equal((await rows(join(f.root, '_system/logs/events.jsonl'))).filter(row => row.kind === 'direct' && row.path === target).length, 1);
  await fresh();
  const racy = await count();
  assert.equal(await rebuild(), 'complete');
  assert.ok(await count() > racy, 'Recently changed files are always reread');
  await pause(2200); await rebuild();
  const beforeReplacement = await count(), replacement = join(f.root, 'Eget material', 'replacement.tmp');
  await writeFile(replacement, await readFile(join(f.root, target)));
  await rename(replacement, join(f.root, target));
  assert.equal(await rebuild(), 'complete');
  assert.ok(await count() > beforeReplacement, 'A replacement inode is reread even with identical bytes');
  await writeFile(join(f.root, 'mallar/foundation.md'), (await readFile(join(f.root, 'mallar/foundation.md'), 'utf8')) + '\nFabricated hand edit.\n');
  assert.equal(await rebuild(), 'complete'); await fresh();
});
