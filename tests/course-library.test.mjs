import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import { logFixture } from './log-fixture.mjs';
import { hash, snapshotWithoutCallLog } from './helpers.mjs';
import { workspaceReadRef } from '../dist/workspace-read.js';

const inventory = JSON.parse(await readFile('method-library-inventory.json', 'utf8')).files;
const flat = new Set(['foundation', 'entry', 'appropriation', 'making-sense', 'connecting',
  'developing-orientation', 'surveying', 'setting-direction', 're-orienting', 'finding-relevance']);
const destination = source => {
  const name = source.split('/').at(-1);
  return flat.has(name.slice(0, -3)) ? name : source.slice('methodology/'.length);
};
const json = async path => JSON.parse(await readFile(path, 'utf8'));
async function course(f, ref, name) {
  const request = { workspaceRef: ref, name, operationId: randomUUID() };
  const asked = await f.call('init_course', request);
  assert.equal(asked.code, 'NEEDS_CONFIRMATION', JSON.stringify(asked));
  const made = await f.call('init_course', { ...request, confirm: asked.confirmation.token });
  assert.equal(made.ok, true, JSON.stringify(made));
  return made;
}

test('new study folders and courses contain exactly the 36 library sources, with nested register rows and overview navigation', async t => {
  const f = await logFixture(t), setup = await f.initialise();
  const marker = await json(join(f.root, '.sekundanten.json'));
  assert.equal(marker.layout.files.length, 38);
  const made = await course(f, setup.workspace.ref, 'Fabricated complete library');
  const record = await json(join(f.root, made.course.folder, '_system/kurs.json'));
  assert.equal(record.layout, '2');
  assert.deepEqual(record.copies.map(copy => copy.path).sort(), inventory.map(file => 'method/' + destination(file.path)).sort());
  const layout = await json('workspace-layout.json');
  for (const file of inventory) {
    const source = await readFile(file.path), path = destination(file.path);
    assert.deepEqual(await readFile(join(f.root, 'mallar', path)), source, file.path);
    assert.deepEqual(await readFile(join(f.root, made.course.folder, 'method', path)), source, file.path);
    const header = parse(source.toString().match(/^---\r?\n([\s\S]*?)^---/m)[1]);
    assert.equal(layout.layout.files.find(entry => entry.source === file.path).version, header.version);
  }
  const rows = await json(join(f.root, '_system/ps-register.json'));
  for (const file of inventory) for (const prefix of ['mallar/', made.course.folder + '/method/'])
    assert.ok(rows.some(row => row.path === prefix + destination(file.path) && row.kind === 'sekundanten-method'), prefix + file.path);
  const overview = await f.call('course_overview', { course: made.course.folder });
  const method = overview.kinds.find(kind => kind.id === 'method');
  assert.ok(method.entries.some(entry => entry.name === 'processes' && entry.type === 'folder' &&
    entry.ref === workspaceReadRef(made.course.folder + '/method/processes')));
});

for (const shape of ['twelve', 'eleven', 'subset']) test(`a ${shape}-file earlier marker keeps its templates and existing course unchanged`, async t => {
  const f = await logFixture(t), setup = await f.initialise();
  const existing = await course(f, setup.workspace.ref, 'Fabricated existing course');
  const existingBefore = await snapshotWithoutCallLog(join(f.root, existing.course.folder));
  const markerPath = join(f.root, '.sekundanten.json'), marker = await json(markerPath);
  const keep = new Set(['components/examine-a-claim.md', 'processes/remembering/retrieving.md']);
  const selected = path => !path.slice('mallar/'.length).includes('/')
    ? shape !== 'eleven' || path !== 'mallar/connecting.md'
    : shape === 'subset' && keep.has(path.slice('mallar/'.length));
  for (const file of marker.layout.files) if (!selected(file.path)) await rm(join(f.root, file.path));
  marker.layout.files = marker.layout.files.filter(file => selected(file.path));
  const folders = marker.layout.folders.filter(folder => !folder.startsWith('mallar/') ||
    marker.layout.files.some(file => file.path.startsWith(folder + '/')));
  for (const folder of [...marker.layout.folders].sort((a, b) => b.split('/').length - a.split('/').length)) if (!folders.includes(folder))
    await rm(join(f.root, folder), { recursive: true });
  marker.layout.folders = folders;
  await writeFile(markerPath, JSON.stringify(marker) + '\n');
  const before = await snapshotWithoutCallLog(join(f.root, 'mallar')), markerBefore = await readFile(markerPath);
  const connected = await f.init.run({ location: f.root });
  assert.equal(connected.ok, true, JSON.stringify(connected));
  assert.deepEqual(connected.missingParts ?? [], []);
  await f.check.bind(f.root, setup.workspace.ref, true);
  const described = await f.describe();
  assert.equal(described.components.find(component => component.kind === 'templates').state, 'present');
  const made = await course(f, setup.workspace.ref, 'Fabricated older template set');
  const record = await json(join(f.root, made.course.folder, '_system/kurs.json'));
  const templates = marker.layout.files.filter(file => !['mallar/kontext.md', 'mallar/manifest.md'].includes(file.path));
  assert.equal(templates.length, shape === 'eleven' ? 9 : shape === 'subset' ? 12 : 10);
  assert.deepEqual(record.copies.map(copy => copy.template).sort(), templates.map(file => file.path).sort());
  for (const copy of record.copies) assert.deepEqual(await readFile(join(f.root, made.course.folder, copy.path)),
    await readFile(join(f.root, copy.template)));
  const text = 'Constructed course text: e\u0301, åäö.\n';
  const saved = await f.call('own_work_create', { course: made.course.folder, folder: 'notes', operationId: randomUUID(),
    title: 'Fabricated older-folder note', text });
  assert.equal(saved.state, 'confirmed', JSON.stringify(saved));
  const savedBytes = await readFile(join(f.root, saved.folder, saved.name));
  assert.equal(hash(savedBytes), saved.revision);
  const separator = Buffer.from('\n---\n'), headerEnd = savedBytes.indexOf(separator, 4);
  assert.notEqual(headerEnd, -1);
  assert.deepEqual(savedBytes.subarray(headerEnd + separator.length), Buffer.from('\n# Fabricated older-folder note\n\n' + text));
  const read = await f.call('own_work_read', { course: made.course.folder, folder: 'notes', target: saved.target });
  assert.deepEqual(Buffer.from(read.document.blocks[0].text), Buffer.from(text));
  if (shape !== 'subset') await assert.rejects(readFile(join(f.root, made.course.folder, 'method/components')), { code: 'ENOENT' });
  const repeated = await f.call('init_course', { workspaceRef: setup.workspace.ref, name: existing.course.name, operationId: randomUUID() });
  assert.equal(repeated.course.state, 'existing');
  assert.deepEqual(await snapshotWithoutCallLog(join(f.root, existing.course.folder)), existingBefore);
  assert.deepEqual(await snapshotWithoutCallLog(join(f.root, 'mallar')), before);
  assert.deepEqual(await readFile(markerPath), markerBefore);
});

for (const [change, mutate] of [
  ['an unrecognised template folder', async (root, layout) => {
    layout.folders.push('mallar/fabricated-unrecognised');
    await mkdir(join(root, 'mallar/fabricated-unrecognised'));
  }],
  ['a changed own-work destination', async (root, layout) => {
    const own = layout.components.find(component => component.kind === 'own'), earlier = own.folder;
    own.folder = 'Fabricated own destination';
    layout.folders = layout.folders.map(folder => folder === earlier ? own.folder : folder);
    await mkdir(join(root, own.folder));
  }],
  ['a changed scope', async (_root, layout) => { layout.scopes[0].label = 'Fabricated changed scope'; }],
  ['a changed component', async (_root, layout) => {
    layout.components.find(component => component.kind === 'portfolio').id = 'fabricated-changed-portfolio';
  }],
  ['an unrecognised top-level folder', async (root, layout) => {
    layout.folders.push('Fabricated extra folder');
    await mkdir(join(root, 'Fabricated extra folder'));
  }],
  ['a missing required top-level folder', async (root, layout) => {
    layout.folders = layout.folders.filter(folder => folder !== 'min-riktning');
    await rm(join(root, 'min-riktning'), { recursive: true });
  }],
]) test(`${change} still differs and refuses saving without changes`, async t => {
  const f = await logFixture(t), setup = await f.initialise();
  const path = join(f.root, '.sekundanten.json'), marker = await json(path);
  await mutate(f.root, marker.layout);
  await writeFile(path, JSON.stringify(marker));
  await f.check.bind(f.root, setup.workspace.ref, true);
  const checked = await f.check.check();
  assert.equal(checked.binding, 'bound');
  assert.equal(checked.layout, 'differs');
  const before = await snapshotWithoutCallLog(f.root);
  const refused = await f.call('own_work_create', { operationId: randomUUID(), title: 'Never saved', text: 'Constructed refused text.\n' });
  assert.equal(refused.code, 'WORKSPACE_LAYOUT_MISMATCH');
  assert.equal(refused.effect, 'none');
  assert.deepEqual(await snapshotWithoutCallLog(f.root), before);
});

test('recorded nested templates and folders remain required, and method descendants refuse writes without effect', async t => {
  const f = await logFixture(t), setup = await f.initialise();
  const made = await course(f, setup.workspace.ref, 'Fabricated protected library');
  const folder = 'method/processes/remembering', before = await snapshotWithoutCallLog(join(f.root, made.course.folder));
  for (const [tool, args] of [
    ['own_work_create', { course: made.course.folder, folder, title: 'Never saved', text: 'Constructed refused text.\n' }],
    ['course_folder_create', { course: made.course.folder, folder, name: 'Never created' }],
    ['material_add_sek', { under: workspaceReadRef(made.course.folder + '/' + folder), name: 'Never imported.txt',
      mediaType: 'text/plain', content: Buffer.from('Constructed refused import.').toString('base64') }],
  ]) {
    const refused = await f.call(tool, { ...args, operationId: randomUUID() });
    assert.equal(refused.ok, false, JSON.stringify(refused));
    assert.equal(refused.effect, 'none');
    assert.deepEqual(await snapshotWithoutCallLog(join(f.root, made.course.folder)), before);
  }
  await rm(join(f.root, 'mallar/processes/remembering/retrieving.md'));
  const inspected = await f.init.inspectLayout(f.root);
  assert.ok(inspected.some(part => part.path === 'mallar/processes/remembering/retrieving.md' && part.status === 'missing'));
  const refused = await f.call('init_course', { workspaceRef: setup.workspace.ref, name: 'Fabricated missing source', operationId: randomUUID() });
  assert.equal(refused.code, 'TEMPLATE_MISSING');
  await rm(join(f.root, 'mallar/processes/remembering'), { recursive: true });
  assert.ok((await f.init.inspectLayout(f.root)).some(part => part.path === 'mallar/processes/remembering' && part.status === 'missing'));
});
