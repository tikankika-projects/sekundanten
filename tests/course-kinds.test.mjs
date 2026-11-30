import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { cp, mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { test } from 'node:test';
import { z } from 'zod';
import { CourseInit } from '../dist/init-course.js';
import { logFixture } from './log-fixture.mjs';
import { temporaryDirectory } from './helpers.mjs';

const folders = ['method', 'context', 'manifesto', 'manifesto/earlier', 'saved', 'saved/intentions',
  'notes', 'texts', 'material', 'finished', 'hand-ins', 'journal', 'reflections', '_system', '_system/logs',
  'method/becoming', 'method/capacities', 'method/capacities/omdome', 'method/capacities/self-regulated-learning',
  'method/components', 'method/processes', 'method/processes/remembering', 'method/technical'];
const declaration = () => ({ kinds: [
  { id: 'notes', name: 'Fabricated notes', description: 'Constructed notes for a course.', folder: 'notes', earlierFolder: 'anteckningar' },
  { id: 'texts', name: 'Fabricated texts', description: 'Constructed texts for a course.', folder: 'texts' },
] });
async function packageFixture(t) {
  const root = await temporaryDirectory(t, 'sek-course-kinds-');
  await mkdir(join(root, 'vendor'));
  await symlink(resolve('vendor/init-basis'), join(root, 'vendor/init-basis'), process.platform === 'win32' ? 'junction' : 'dir');
  await cp('course-layout.json', join(root, 'course-layout.json'));
  await cp('context-declaration.json', join(root, 'context-declaration.json'));
  return { root, config: JSON.parse(await readFile('workspace-layout.json', 'utf8')) };
}

test('a new course has exactly layout 2 folders, a layout record and method copies', async t => {
  const f = await logFixture(t), setup = await f.initialise();
  const request = { workspaceRef: setup.workspace.ref, name: 'Fabricated layout course', operationId: randomUUID() };
  const asked = await f.call('init_course', request);
  const made = await f.call('init_course', { ...request, confirm: asked.confirmation.token });
  assert.equal(made.ok, true, JSON.stringify(made));
  const root = join(f.root, made.course.folder);
  async function directories(parent, prefix = '') {
    const result = [];
    for (const entry of await readdir(join(parent, prefix), { withFileTypes: true })) if (entry.isDirectory()) {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      result.push(path, ...await directories(parent, path));
    }
    return result.sort();
  }
  assert.deepEqual(await directories(root), [...folders].sort());
  const record = JSON.parse(await readFile(join(root, '_system/kurs.json'), 'utf8'));
  assert.equal(record.layout, '2');
  assert.equal(record.format, 'sek-course-1');
  for (const copy of record.copies) {
    assert.equal(copy.path, 'method/' + copy.template.slice('mallar/'.length));
    assert.deepEqual(await readFile(join(root, copy.path)), await readFile(join(f.root, copy.template)));
  }
  assert.equal(record.copies.length, 36);
});

test('kind names and descriptions load directly from the declaration', async t => {
  const f = await packageFixture(t), value = declaration();
  await writeFile(join(f.root, 'course-kinds.json'), JSON.stringify(value));
  const { loadCourseKinds } = await import('../dist/course-kinds.js');
  assert.deepEqual(await loadCourseKinds(f.root), value);
  assert.ok(await CourseInit.configure(f.root, f.config) instanceof CourseInit);
  value.kinds[0].name = 'Changed fixture name';
  value.kinds[0].description = 'Changed fixture description.';
  await writeFile(join(f.root, 'course-kinds.json'), JSON.stringify(value));
  assert.deepEqual(await loadCourseKinds(f.root), value);
  assert.ok(await CourseInit.configure(f.root, f.config) instanceof CourseInit);
});

test('the own texts and working material labels load as written in the course kinds file', async () => {
  const { loadCourseKinds } = await import('../dist/course-kinds.js');
  const { kinds } = await loadCourseKinds(process.cwd());
  assert.equal(kinds.find(kind => kind.id === 'texts').name, 'Own texts');
  assert.equal(kinds.find(kind => kind.id === 'material').name, 'Working material');
});

test('the earlier course readers accept a record written by init_course', async t => {
  const f = await logFixture(t), setup = await f.initialise();
  const request = { workspaceRef: setup.workspace.ref, name: 'Fabricated compatible course', operationId: randomUUID() };
  const asked = await f.call('init_course', request);
  const made = await f.call('init_course', { ...request, confirm: asked.confirmation.token });
  assert.equal(made.ok, true, JSON.stringify(made));
  const record = JSON.parse(await readFile(join(f.root, made.course.folder, '_system/kurs.json'), 'utf8'));
  assert.equal(record.layout, '2');
  // Exact record predicates from fc70bd3: init-course.ts:33 and own-work-store.ts:418–419.
  const recordSchema = z.object({ format: z.literal("sek-course-1"), name: z.string(), workspace: z.string() });
  assert.equal(recordSchema.parse(record).workspace, setup.workspace.ref);
  const layout = { storeId: setup.workspace.ref.slice('workspace:'.length) };
  assert.equal(record.format !== 'sek-course-1' || record.workspace !== `workspace:${layout.storeId}`, false);
  assert.equal(record.name !== basename(made.course.folder), false);
});

for (const [guard, mutate] of [
  ['duplicate id', value => { value.kinds[1].id = value.kinds[0].id; }],
  ['invalid id', value => { value.kinds[0].id = 'Notes_1'; }],
  ['unknown folder', value => { value.kinds[0].folder = 'absent'; }],
  ['system folder', value => { value.kinds[0].folder = '_system'; }],
  ['system descendant', value => { value.kinds[0].folder = '_system/logs'; }],
  ['unknown earlier folder', value => { value.kinds[0].earlierFolder = 'absent'; }],
  ['shared folder', value => { value.kinds[1].folder = value.kinds[0].folder; }],
  ['shared earlier folder', value => { value.kinds[1].earlierFolder = value.kinds[0].earlierFolder; }],
  ['empty name', value => { value.kinds[0].name = ''; }],
  ['long name', value => { value.kinds[0].name = 'x'.repeat(81); }],
  ['empty description', value => { value.kinds[0].description = ''; }],
  ['long description', value => { value.kinds[0].description = 'x'.repeat(201); }],
  ['LF description', value => { value.kinds[0].description = 'First\nSecond'; }],
  ['CR description', value => { value.kinds[0].description = 'First\rSecond'; }],
  ['trailing LF description', value => { value.kinds[0].description = 'First\n'; }],
  ['trailing CR description', value => { value.kinds[0].description = 'First\r'; }],
  ['unknown kind field', value => { value.kinds[0].extra = true; }],
  ['unknown declaration field', value => { value.extra = true; }],
]) test(`course configuration refuses a kinds declaration with ${guard}`, async t => {
  const f = await packageFixture(t), value = declaration();
  mutate(value);
  await writeFile(join(f.root, 'course-kinds.json'), JSON.stringify(value));
  await assert.rejects(CourseInit.configure(f.root, f.config), { code: 'LAYOUT_INVALID' });
});
