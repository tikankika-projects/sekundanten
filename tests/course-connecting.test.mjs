import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { loadCatalogue } from '../dist/catalogue.js';
import { logFixture } from './log-fixture.mjs';
import { snapshotWithoutCallLog } from './helpers.mjs';

const connecting = 'mallar/connecting.md';
const request = (ref, name) => ({ workspaceRef: ref, name, operationId: randomUUID() });
async function makeCourse(f, ref, name) {
  const args = request(ref, name), proposal = await f.call('init_course', args);
  assert.equal(proposal.code, 'NEEDS_CONFIRMATION', JSON.stringify(proposal));
  const made = await f.call('init_course', { ...args, confirm: proposal.confirmation.token });
  assert.equal(made.ok, true, JSON.stringify(made));
  return made;
}
const courseRecord = async (f, made) => JSON.parse(await readFile(join(f.root, made.course.folder, '_system/kurs.json'), 'utf8'));

test('a new study folder installs Connecting and copies all 36 method texts into each new course', async t => {
  const f = await logFixture(t); const setup = await f.initialise();
  const installed = JSON.parse(await readFile(join(f.root, '.sekundanten.json'), 'utf8')).layout.files;
  assert.equal(installed.length, 38);
  const inspected = (await f.init.inspectLayout(f.root)).filter(part => part.kind === 'template');
  assert.deepEqual(inspected.map(part => part.path), installed.map(file => file.path));
  assert.ok(inspected.every(part => part.status === 'present'));
  const made = await makeCourse(f, setup.workspace.ref, 'Fabricated new course');
  const record = await courseRecord(f, made);
  assert.equal(record.copies.length, 36);
  assert.ok(record.copies.some(copy => copy.template === connecting && copy.path === 'method/connecting.md'));
  assert.deepEqual(await readFile(join(f.root, made.course.folder, 'method/connecting.md')), await readFile(join(f.root, connecting)));
});

test('a 0.0.14-shaped folder keeps nine installed method texts and makes a new course without repair', async t => {
  const f = await logFixture(t, { version: '0.0.14' });
  f.init.config.layout.files = f.init.config.layout.files.filter(file => !file.path.slice('mallar/'.length).includes('/'));
  f.init.config.layout.folders = f.init.config.layout.folders.filter(folder => !folder.startsWith('mallar/'));
  const setup = await f.initialise();
  // Earlier releases installed nine method texts, plus the two context/statement templates.
  const markerPath = join(f.root, '.sekundanten.json');
  const marker = JSON.parse(await readFile(markerPath, 'utf8'));
  marker.layout.files = marker.layout.files.filter(file => file.path !== connecting);
  await writeFile(markerPath, JSON.stringify(marker, null, 2) + '\n');
  await rm(join(f.root, connecting), { force: true });
  const before = await snapshotWithoutCallLog(join(f.root, 'mallar'));
  assert.equal((await readdir(join(f.root, 'mallar'))).length, 11);
  const markerBefore = await readFile(markerPath);
  const connected = await f.init.run({ location: f.root });
  assert.equal(connected.ok, true, JSON.stringify(connected));
  assert.equal(connected.alreadyInitialised, true);
  assert.equal(connected.confirmation, undefined);
  assert.equal(connected.code, undefined);
  assert.deepEqual(connected.missingParts ?? [], []);
  // Reconnect after constructing the earlier release's completion record.
  await f.check.bind(f.root, setup.workspace.ref, true);
  const described = await f.describe();
  assert.equal(described.components.find(component => component.kind === 'templates').state, 'present');
  const started = await f.call('sekundanten_start');
  assert.equal(started.folder.binding, 'bound');
  assert.equal(started.tools.init_workspace_sek, 'done');
  assert.doesNotMatch(started.say.join(' '), /Delar saknas|Parts missing|connecting\.md/);
  const made = await makeCourse(f, setup.workspace.ref, 'Fabricated older-folder course');
  const record = await courseRecord(f, made);
  assert.equal(record.copies.length, 9);
  assert.ok(record.copies.every(copy => copy.template !== connecting));
  await assert.rejects(readFile(join(f.root, made.course.folder, 'method/connecting.md')), { code: 'ENOENT' });
  const manifest = JSON.parse(await readFile(join(f.root, made.course.folder, '_system/ps-manifest.json'), 'utf8'));
  assert.equal(manifest.files.length, 9);
  assert.deepEqual(await snapshotWithoutCallLog(join(f.root, 'mallar')), before);
  assert.deepEqual(await readFile(markerPath), markerBefore);
  const after = await snapshotWithoutCallLog(f.root);
  const repeat = await f.call('init_course', request(setup.workspace.ref, made.course.name));
  assert.equal(repeat.course.state, 'existing');
  assert.deepEqual(await snapshotWithoutCallLog(f.root), after);
  const catalogue = await loadCatalogue(resolve('method-manifest.json'));
  assert.ok(catalogue.read('connecting', catalogue.releaseIdentity).texts.some(text => text.id === 'connecting'));
});

test('Connecting recorded as installed but missing still refuses before any course write', async t => {
  const f = await logFixture(t); const setup = await f.initialise();
  await rm(join(f.root, connecting), { force: true });
  const before = await snapshotWithoutCallLog(f.root);
  const reply = await f.call('init_course', request(setup.workspace.ref, 'Fabricated missing-template course'));
  assert.equal(reply.code, 'TEMPLATE_MISSING', JSON.stringify(reply));
  assert.equal(reply.step, 'template:' + connecting);
  assert.deepEqual(await snapshotWithoutCallLog(f.root), before);
  const inspected = await f.init.inspectLayout(f.root);
  assert.ok(inspected.some(part => part.path === connecting && part.status === 'missing'));
  const described = await f.describe();
  assert.equal(described.components.find(component => component.kind === 'templates').state, 'incomplete');
  const rerun = await f.call('init_workspace_sek', { location: f.root });
  assert.deepEqual(rerun.missingParts, [{ kind: 'template', path: connecting }]);
});

test('an unrecorded required template stays missing in inspection and refuses course creation', async t => {
  const f = await logFixture(t); const setup = await f.initialise();
  const markerPath = join(f.root, '.sekundanten.json');
  const marker = JSON.parse(await readFile(markerPath, 'utf8'));
  const path = 'mallar/foundation.md';
  marker.layout.files = marker.layout.files.filter(file => file.path !== path);
  await writeFile(markerPath, JSON.stringify(marker, null, 2) + '\n');
  await rm(join(f.root, path));
  await f.check.bind(f.root, setup.workspace.ref, true);
  const inspected = await f.init.inspectLayout(f.root);
  assert.ok(inspected.some(part => part.kind === 'template' && part.path === path && part.status === 'missing'));
  const described = await f.describe();
  assert.equal(described.components.find(component => component.kind === 'templates').state, 'incomplete');
  const rerun = await f.call('init_workspace_sek', { location: f.root });
  assert.deepEqual(rerun.missingParts, [{ kind: 'template', path }]);
  const before = await snapshotWithoutCallLog(f.root);
  const refused = await f.call('init_course', request(setup.workspace.ref, 'Fabricated required-template course'));
  assert.equal(refused.code, 'TEMPLATE_MISSING');
  assert.equal(refused.step, 'template:' + path);
  assert.deepEqual(await snapshotWithoutCallLog(f.root), before);
});
