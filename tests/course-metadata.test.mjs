import { testTime } from './time.mjs';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { logFixture } from './log-fixture.mjs';
import { destinationMatches } from './filesystem-destination.mjs';
import { rows, snapshotWithoutCallLog } from './helpers.mjs';
import { validBlock, validManifest } from '../vendor/ps-metadata-001/metadata.mjs';
import { workspaceReadRef } from '../dist/workspace-read.js';
import { setTimeout as pause } from 'node:timers/promises';
import { WorkspaceInit } from '../dist/init-workspace.js';
import { CourseInit } from '../dist/init-course.js';

const json = async path => JSON.parse(await readFile(path, 'utf8'));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
for (const metadata of ['missing', 'malformed']) test(`optional ${metadata} method metadata cannot stop configuration or completed setup`, async t => {
  const f = await logFixture(t), packageRoot = join(f.allowed, 'package');
  await mkdir(packageRoot);
  await cp('vendor/init-basis', join(packageRoot, 'vendor/init-basis'), { recursive: true });
  for (const path of ['workspace-layout.json', 'course-layout.json', 'course-kinds.json', 'context-declaration.json']) await cp(path, join(packageRoot, path));
  const layout = await json('workspace-layout.json');
  for (const file of layout.layout.files) {
    await mkdir(join(packageRoot, file.source, '..'), { recursive: true });
    await writeFile(join(packageRoot, file.source), 'Constructed template bytes.\n');
  }
  if (metadata === 'malformed') await writeFile(join(packageRoot, 'method-manifest.json'), '{');
  const init = await WorkspaceInit.configure(packageRoot, f.allowed, 'fabricated', { stateDir: join(f.allowed, 'metadata-state') });
  const courses = await CourseInit.configure(packageRoot, init.config);
  const made = await init.run({ location: f.root }, { askHost: async () => 'accept' });
  assert.equal(made.ok, true, JSON.stringify(made));
  assert.equal(made.metadataWarning, 'METHOD_MANIFEST_UNAVAILABLE');
  assert.equal(made.created.includes('_system/ps-manifest.json'), false);
  const request = { workspaceRef: made.workspace.ref, operationId: randomUUID(), name: 'Fabricated optional metadata' };
  const course = await courses.run(f.root, request, async () => 'accept');
  assert.equal(course.ok, true, JSON.stringify(course));
  assert.equal(course.step, 'manifest'); assert.equal(course.metadataWarning, 'METHOD_MANIFEST_UNAVAILABLE');
  assert.equal(course.created.includes(course.course.folder + '/_system/ps-manifest.json'), false);
  assert.equal((await json(join(f.root, course.course.folder, '_system/kurs.json'))).name, request.name);
  assert.equal((await courses.run(f.root, request)).course.state, 'existing');
});

async function manifest(root, paths) {
  const value = await json(join(root, '_system/ps-manifest.json'));
  assert.equal(validManifest(value).valid, true, JSON.stringify(validManifest(value)));
  assert.deepEqual(value.files.map(file => file.path), paths);
  const inventory = await Promise.all([...paths].sort().map(async path => ({ path, sha256: hash(await readFile(join(root, path))) })));
  assert.equal(value.bundle.sourceSha256, hash(JSON.stringify(inventory)));
  assert.equal(value.bundle.id, 'sekundanten-method');
  assert.equal(value.bundle.version, (await json('method-manifest.json')).release);
  assert.equal(Object.hasOwn(value, 'left'), false);
  for (const id of [value.id, ...value.files.map(file => file.id)]) assert.match(id, /^[0-9a-f-]{36}$/);
  assert.equal(new Set([value.id, ...value.files.map(file => file.id)]).size, paths.length + 1);
  return value;
}

test('real setup writes both manifests and course ps, preserving copied bytes and old course bindings', async t => {
  const f = await logFixture(t), made = await f.initialise(); assert.equal(made.ok, true);
  const layout = await json('workspace-layout.json'), copies = (await json('course-layout.json')).copies;
  const workspaceManifest = await manifest(f.root, layout.layout.files.map(file => file.path));
  assert.ok(made.created.includes('_system/ps-manifest.json'));
  const template = copies[0].template;
  await writeFile(join(f.root, template), '---\ntitle: Fabricated teacher edit\n---\nConstructed amended method copy.\n');
  let first;
  for (const name of ['Fabricated course one', 'Fabricated course two']) {
    const request = { workspaceRef: made.workspace.ref, operationId: randomUUID(), name };
    const question = await f.call('init_course', request);
    const result = await f.call('init_course', { ...request, confirm: question.confirmation.token });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(result.created.slice(-2), [result.course.folder + '/_system/ps-manifest.json', result.course.folder + '/_system/kurs.json']);
    const root = join(f.root, result.course.folder), recordPath = join(root, '_system/kurs.json'), record = await json(recordPath);
    assert.equal(validBlock(record.ps).valid, true, JSON.stringify(validBlock(record.ps)));
    assert.equal(record.ps.origin, 'system'); assert.equal(record.ps.actor, 'learner');
    assert.equal(record.ps.operation, request.operationId); assert.equal(record.ps.created, record.createdAt); assert.equal(record.ps.updated, record.createdAt);
    const current = await manifest(root, copies.map(copy => copy.path));
    assert.notEqual(current.id, workspaceManifest.id);
    if (first) assert.notEqual(current.id, first.id); else first = current;
    assert.deepEqual(await readFile(join(root, copies[0].path)), await readFile(join(f.root, template)));
    const save = () => f.call('own_work_create', { course: result.course.folder, folder: 'notes', operationId: randomUUID(), title: 'Fabricated course note', text: 'Constructed note.\n' });
    assert.equal((await save()).state, 'confirmed');
    delete record.ps; await writeFile(recordPath, JSON.stringify(record) + '\n');
    assert.equal((await f.call('init_course', request)).course.state, 'existing');
    assert.equal((await save()).state, 'confirmed');
  }
  const retained = await readFile(join(f.root, '_system/ps-manifest.json'));
  assert.equal((await f.call('init_workspace_sek', { location: f.root })).ok, true);
  assert.deepEqual(await readFile(join(f.root, '_system/ps-manifest.json')), retained);
  assert.equal((await f.init.describe(f.root)).ok, true);
  const tree = await f.call('workspace_tree_sek', { scope: 'scope:workspace' });
  assert.equal(JSON.stringify(tree).includes('ps-manifest.json'), false);
  assert.equal((await f.call('file_read_sek', { ref: workspaceReadRef('_system/ps-manifest.json') })).ok, false);
});

test('manifest publication failure does not refuse setup and is logged without a creation claim', async t => {
  const f = await logFixture(t), original = f.init.basis.initWorkspace;
  f.init.basis = { ...f.init.basis, initWorkspace: async (...args) => {
    const result = await original(...args);
    if (result.ok && !result.alreadyInitialised) await mkdir(join(f.root, '_system/ps-manifest.json'), { recursive: true });
    return result;
  } };
  const made = await f.initialise();
  assert.equal(made.ok, true, JSON.stringify(made));
  assert.equal(made.metadataWarning, 'METHOD_MANIFEST_UNAVAILABLE');
  assert.equal(made.created.includes('_system/ps-manifest.json'), false);
  assert.equal((await f.init.describe(f.root)).ok, true);
  const deadline = Date.now() + testTime(5000);
  for (;;) {
    const lines = await rows(join(f.root, '_system/logs/calls.jsonl'), { completeLinesOnly: true })
      .catch(error => { if (error.code === 'ENOENT') return []; throw error; });
    if (lines.some(line => line.tool === 'init_workspace_sek' && line.code === 'METHOD_MANIFEST_UNAVAILABLE' && line.outcome === 'ok')) break;
    assert.ok(Date.now() < deadline, 'Successful setup must log its metadata warning'); await pause(10);
  }
  await rm(join(f.root, '_system/ps-manifest.json'), { recursive: true });
});

test('course manifest publication never replaces a concurrent creator on the real filesystem', async t => {
  const f = await logFixture(t), made = await f.initialise(), original = fs.promises.link;
  const folder = 'kurser/Fabricated manifest collision', path = join(f.root, folder, '_system/ps-manifest.json');
  let collided = false;
  fs.promises.link = async (from, to) => {
    if (await destinationMatches(to, path)) { collided = true; await writeFile(path, 'Constructed concurrent manifest.\n', { flag: 'wx' }); }
    return original(from, to);
  }; syncBuiltinESMExports();
  let result;
  try {
    result = await f.courses.run(f.root, { workspaceRef: made.workspace.ref, operationId: randomUUID(), name: 'Fabricated manifest collision' }, async () => 'accept');
  } finally { fs.promises.link = original; syncBuiltinESMExports(); }
  assert.equal(collided, true);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.metadataWarning, 'METHOD_MANIFEST_UNAVAILABLE');
  assert.equal(result.created.includes(folder + '/_system/ps-manifest.json'), false);
  assert.equal(await readFile(path, 'utf8'), 'Constructed concurrent manifest.\n');
  assert.ok(result.created.includes(folder + '/_system/kurs.json'));
});

test('workspace manifest follows an enlarged layout file list rather than a fixed set', async t => {
  const f = await logFixture(t);
  f.init.config.layout.files.push({ path: 'mallar/fabricated-extra.md', source: join(process.cwd(), 'templates/kontext.md') });
  const result = await f.initialise(); assert.equal(result.ok, true);
  const current = await json(join(f.root, '_system/ps-manifest.json'));
  assert.equal(validManifest(current).valid, true);
  assert.deepEqual(current.files.map(file => file.path), f.init.config.layout.files.map(file => file.path));
  assert.equal(current.files.at(-1).path, 'mallar/fabricated-extra.md');
});

test('init restores only a missing manifest in a completed workspace and keeps it on later calls', async t => {
  const f = await logFixture(t); await f.initialise();
  const path = join(f.root, '_system/ps-manifest.json');
  await rm(path);
  const before = await snapshotWithoutCallLog(f.root);
  // Exercise the installer directly: server calls separately maintain the derived register.
  const result = await f.init.run({ location: f.root });
  assert.equal(result.ok, true); assert.equal(result.alreadyInitialised, true);
  assert.deepEqual(result.created, ['_system/ps-manifest.json']);
  assert.equal(Object.hasOwn(result, 'metadataWarning'), false);
  const current = await json(path);
  assert.equal(validManifest(current).valid, true);
  assert.deepEqual(current.files.map(file => file.path), f.init.config.layout.files.map(file => file.path));
  assert.deepEqual((await snapshotWithoutCallLog(f.root)).filter(([path]) => path !== '_system/ps-manifest.json'), before);
  const retained = await snapshotWithoutCallLog(f.root);
  const repeat = await f.init.run({ location: f.root });
  assert.equal(repeat.ok, true); assert.equal(repeat.alreadyInitialised, true); assert.deepEqual(repeat.created, []);
  assert.deepEqual(await snapshotWithoutCallLog(f.root), retained);
});


test('manifest restoration uses only the earlier recorded template set, including when newer copies are absent', async t => {
  const f = await logFixture(t); await f.initialise();
  const marker = join(f.root, f.init.config.marker), record = await json(marker);
  const later = record.layout.files.splice(10);
  assert.ok(later.length > 1);
  await writeFile(marker, JSON.stringify(record));
  // Keep one newer copy on disk: neither its presence nor the current package admits it to the manifest.
  for (const file of later.slice(1)) await rm(join(f.root, file.path));
  await rm(join(f.root, '_system/ps-manifest.json'));
  const before = await snapshotWithoutCallLog(f.root);
  const restored = await f.init.run({ location: f.root });
  assert.equal(restored.ok, true); assert.equal(restored.alreadyInitialised, true);
  assert.deepEqual(restored.created, ['_system/ps-manifest.json']);
  assert.equal(restored.metadataWarning, undefined);
  await manifest(f.root, record.layout.files.map(file => file.path));
  assert.deepEqual((await snapshotWithoutCallLog(f.root)).filter(([path]) => path !== '_system/ps-manifest.json'), before);
});

for (const fault of ['unreadable', 'invalid']) test(`manifest restoration leaves the folder unchanged when its reread completion record is ${fault}`, async t => {
  const f = await logFixture(t); await f.initialise();
  await rm(join(f.root, '_system/ps-manifest.json'));
  const original = f.init.basis.readRecord;
  f.init.basis = { ...f.init.basis, readRecord: async path => {
    if (path !== join(f.root, f.init.config.marker)) return original(path);
    if (fault === 'unreadable') throw new Error('Fabricated unreadable completion record');
    const record = await original(path);
    record.layout.files[0].path = '../outside.md';
    return record;
  } };
  const before = await snapshotWithoutCallLog(f.root);
  const recognised = await f.init.run({ location: f.root });
  assert.equal(recognised.ok, true); assert.equal(recognised.alreadyInitialised, true);
  assert.deepEqual(recognised.created, []); assert.equal(recognised.metadataWarning, undefined);
  assert.deepEqual(await snapshotWithoutCallLog(f.root), before);
});

for (const kind of ['workspace', 'course']) test(`${kind} manifest refuses a directory link introduced at creation`, { concurrency: false, skip: process.platform !== 'darwin' }, async t => {
  const f = await logFixture(t); const setup = kind === 'course' ? await f.initialise() : undefined;
  const outside = join(f.allowed, 'outside-manifest'); await mkdir(outside);
  const original = fs.promises.open; let swapped = false;
  fs.promises.open = async function(path, flags, ...rest) {
    const name = String(path);
    if (!swapped && flags & fs.constants.O_CREAT && (name.endsWith('/ps-manifest.json') || name.includes('/.p-'))) {
      const directory = name.slice(0, name.lastIndexOf('/'));
      if (directory.endsWith('/_system')) { fs.renameSync(directory, directory + '-held'); fs.symlinkSync(outside, directory); swapped = true; }
    }
    return original.call(this, path, flags, ...rest);
  }; syncBuiltinESMExports();
  try {
    if (kind === 'workspace') {
      const made = await f.initialise(); assert.equal(made.ok, true); assert.equal(made.metadataWarning, 'METHOD_MANIFEST_UNAVAILABLE');
    } else {
      const request = { workspaceRef: setup.workspace.ref, name: 'Fabricated guarded course', operationId: randomUUID() };
      const proposed = await f.call('init_course', request);
      assert.equal((await f.call('init_course', { ...request, confirm: proposed.confirmation.token })).ok, false);
    }
  } finally { fs.promises.open = original; syncBuiltinESMExports(); }
  assert.equal(swapped, true); assert.deepEqual(fs.readdirSync(outside), []);
});
