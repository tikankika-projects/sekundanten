import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { OwnWorkStore } from '../dist/own-work-store.js';
import { createOwnDocument } from '../dist/own-work-document.js';
import { loadCourseKinds } from '../dist/course-kinds.js';
import { workspaceReadRef } from '../dist/workspace-read.js';
import { snapshotWithoutCallLog } from './helpers.mjs';
import { logFixture } from './log-fixture.mjs';
import { courseWorkspace } from './course-own-work-fixture.mjs';

const folderKindsFile = w => join(w.root, w.course, '_system/folder-kinds.json');
const declaredKinds = async () => (await loadCourseKinds(process.cwd())).kinds;

test('a folder without a kind keeps its reply and creates no kinds file', async t => {
  const w = await courseWorkspace(t);
  const made = await w.call('course_folder_create', { course: w.course, name: 'Untyped fixture', operationId: randomUUID() });
  assert.equal(made.state, 'confirmed', JSON.stringify(made));
  assert.equal(Object.hasOwn(made, 'kind'), false);
  assert.equal(Object.hasOwn(made, 'kindRecorded'), false);
  await assert.rejects(readFile(folderKindsFile(w)), { code: 'ENOENT' });
});

test('a course folder kind is recorded separately and read-modify-write retains other entries', async t => {
  const w = await courseWorkspace(t), kinds = await declaredKinds();
  const request = { course: w.course, folder: 'saved', name: 'Typed fixture', operationId: randomUUID(), kind: kinds[0].id };
  const made = await w.call('course_folder_create', request);
  assert.equal(made.state, 'confirmed', JSON.stringify(made));
  assert.equal(made.kindRecorded, true); assert.equal(made.kind, request.kind);
  const value = { format: 'sek-folder-kinds-1', folders: { 'saved/Typed fixture': request.kind } };
  assert.deepEqual(JSON.parse(await readFile(folderKindsFile(w), 'utf8')), value);
  assert.equal(JSON.parse(await readFile(join(w.root, '_system/own-work/folders', `${request.operationId}.json`))).kind, undefined);
  const bytes = await readFile(folderKindsFile(w));
  const replay = await w.call('course_folder_create', request);
  assert.equal(replay.kindRecorded, true); assert.deepEqual(replay.receipt, made.receipt);
  assert.deepEqual(await readFile(folderKindsFile(w)), bytes);
  const second = await w.call('course_folder_create', { ...request, folder: '', name: 'Other typed fixture', operationId: randomUUID(), kind: kinds[1].id });
  assert.equal(second.kindRecorded, true);
  value.folders['Other typed fixture'] = kinds[1].id;
  assert.deepEqual(JSON.parse(await readFile(folderKindsFile(w), 'utf8')), value);
  const conflict = await w.call('course_folder_create', { ...request, kind: kinds[1].id });
  assert.equal(conflict.code, 'OPERATION_CONFLICT'); assert.equal(conflict.effect, 'none');
});

test('an unknown course folder kind lists configured kinds before creating a folder or record', async t => {
  const w = await courseWorkspace(t), request = { course: w.course, name: 'Never typed', operationId: randomUUID(), kind: 'unknown-fixture-kind' };
  const before = await snapshotWithoutCallLog(w.root);
  const reply = await w.call('course_folder_create', request);
  assert.equal(reply.ok, false); assert.equal(reply.code, 'INVALID_INPUT'); assert.equal(reply.effect, 'none');
  assert.deepEqual(reply.kinds, (await declaredKinds()).map(({ id, name }) => ({ id, name })));
  assert.match(reply.personTexts.en, /kind.*not one of.*course kinds.*[Nn]othing was created/);
  assert.match(reply.personTexts.sv, /typ.*inte.*kurs.*[Ii]nget skapades/);
  assert.equal(reply.personView.firstSentence, '/personTexts');
  assert.deepEqual(await snapshotWithoutCallLog(w.root), before);
});

for (const [guard, existing] of [
  ['unparseable', () => '{'],
  ['invalid format', () => JSON.stringify({ format: 'other', folders: {} })],
  ['invalid entry', () => JSON.stringify({ format: 'sek-folder-kinds-1', folders: { '../outside': 'fabricated' } })],
  ['size limit', () => {
    const value = { format: 'sek-folder-kinds-1', folders: { 'Other fixture': '' } };
    value.folders['Other fixture'] = 'x'.repeat(64 * 1024 - Buffer.byteLength(JSON.stringify(value)));
    return JSON.stringify(value);
  }],
]) test(`an existing ${guard} kinds file is preserved while the folder is confirmed`, async t => {
  const w = await courseWorkspace(t), kind = (await declaredKinds())[0].id, bytes = Buffer.from(existing());
  await writeFile(folderKindsFile(w), bytes);
  const request = { course: w.course, name: 'Partly recorded fixture', operationId: randomUUID(), kind };
  const reply = await w.call('course_folder_create', request);
  assert.equal(reply.ok, true, JSON.stringify(reply)); assert.equal(reply.state, 'confirmed'); assert.equal(reply.kindRecorded, false);
  assert.equal(reply.kind, undefined);
  assert.match(reply.personTexts.en, /folder.*created.*kind.*could not be confirmed as recorded/);
  assert.match(reply.personTexts.sv, /[Mm]appen.*skapats.*inte.*bekräfta att typen registrerades/);
  assert.equal(reply.personView.firstSentence, '/personTexts');
  assert.ok((await lstat(join(w.root, reply.folder))).isDirectory());
  const recordPath = join(w.root, '_system/own-work/folders', `${request.operationId}.json`), record = await readFile(recordPath);
  assert.equal(JSON.parse(record).state, 'confirmed');
  assert.deepEqual(await readFile(folderKindsFile(w)), bytes);
  await rm(folderKindsFile(w));
  const retry = await w.call('course_folder_create', request);
  assert.equal(retry.kindRecorded, true, JSON.stringify(retry)); assert.deepEqual(retry.receipt, reply.receipt);
  assert.deepEqual(await readFile(recordPath), record);
  assert.deepEqual(JSON.parse(await readFile(folderKindsFile(w))), { format: 'sek-folder-kinds-1', folders: { [request.name]: kind } });
});

test('retry never changes a different kind already recorded for that folder path', async t => {
  const w = await courseWorkspace(t), kinds = await declaredKinds();
  const request = { course: w.course, name: 'Conflicting typed fixture', operationId: randomUUID(), kind: kinds[0].id };
  assert.equal((await w.call('course_folder_create', request)).kindRecorded, true);
  const bytes = Buffer.from(JSON.stringify({ format: 'sek-folder-kinds-1', folders: { [request.name]: kinds[1].id } }));
  await writeFile(folderKindsFile(w), bytes);
  const reply = await w.call('course_folder_create', request);
  assert.equal(reply.ok, true); assert.equal(reply.state, 'confirmed'); assert.equal(reply.kindRecorded, false);
  assert.deepEqual(await readFile(folderKindsFile(w)), bytes);
});

for (const earlier of [true, false]) for (const [state, bytes] of [
  ['valid', JSON.stringify({ format: 'sek-folder-kinds-1', folders: { 'Fixture folder': 'fabricated-kind' } })],
  ['invalid', '{'], ['empty', ''],
]) test(`${earlier ? 'an older' : 'a new'} course ignores the ${state} kinds file on all no-kind paths`, async t => {
  const w = await courseWorkspace(t, 'Fabricated unaffected course', earlier), folder = earlier ? 'sparat' : 'saved';
  await writeFile(folderKindsFile(w), bytes);
  const location = { course: w.course, folder };
  const saved = await w.call('own_work_create', { ...location, operationId: randomUUID(), title: 'Unaffected fixture', text: 'Constructed retained text.\n' });
  assert.equal(saved.state, 'confirmed', JSON.stringify(saved));
  assert.deepEqual((await w.call('own_work_list', { ...location, workspaceId: w.workspaceId })).documents.map(row => row.target), [saved.target]);
  const read = await w.call('own_work_read', { ...location, target: saved.target });
  assert.equal(read.document.blocks[0].text, 'Constructed retained text.\n');
  const changed = await w.call('own_work_commit', { ...location, target: saved.target, operationId: randomUUID(), expectedRevision: read.document.revision,
    changes: { properties: { set: { title: 'Changed unaffected fixture' } } } });
  assert.equal(changed.state, 'confirmed', JSON.stringify(changed));
  const made = await w.call('course_folder_create', { ...location, name: 'Unaffected folder', operationId: randomUUID() });
  assert.equal(made.state, 'confirmed', JSON.stringify(made));
  assert.equal(Object.hasOwn(made, 'kind'), false); assert.equal(Object.hasOwn(made, 'kindRecorded'), false);
  assert.equal(await readFile(folderKindsFile(w), 'utf8'), bytes);
});

test('the course folder action and scope operation serialise the optional kind field', async t => {
  const w = await courseWorkspace(t), describe = await w.describe();
  const action = describe.actions.find(action => action.name === 'course_folder_create');
  const operation = describe.scopes.flatMap(scope => scope.operations ?? []).find(operation => operation.name === 'course_folder_create');
  for (const declaration of [action, operation]) {
    assert.equal(declaration.inputSchema.properties.kind.type, 'string');
    assert.equal(declaration.inputSchema.properties.kind.maxLength, 64);
    assert.equal(declaration.inputSchema.required.includes('kind'), false);
    assert.match(declaration.inputSchema.properties.kind.description, /optional kind id.*course kinds.*without a kind.*before.*unknown kind.*lists the kinds/i);
  }
});

for (const failure of ['write error', 'published write error', 'changed binding']) test(`a kind ${failure} after folder confirmation keeps the confirmed folder`, async t => {
  const w = await courseWorkspace(t), kind = (await declaredKinds())[0].id;
  const existing = Buffer.from(JSON.stringify({ format: 'sek-folder-kinds-1', folders: {} }));
  if (failure !== 'changed binding') await writeFile(folderKindsFile(w), existing);
  const observer = join(w.parent, 'kind-failure-observer.mjs');
  const injectionMarker = join(w.parent, 'kind-failure-injected');
  await writeFile(observer, `import fs from 'node:fs/promises'; import { syncBuiltinESMExports } from 'node:module';
import { basename, dirname } from 'node:path';
const nativeLstat = fs.lstat, nativeRename = fs.rename;
let injected = false;
if (process.env.SEK_KIND_FAILURE !== 'changed binding') fs.rename = async (from, to, ...rest) => {
  if (basename(String(to)) === basename(process.env.SEK_KIND_PATH) &&
      await fs.realpath(dirname(String(to))) === await fs.realpath(dirname(process.env.SEK_KIND_PATH))) {
    if (process.env.SEK_KIND_FAILURE === 'published write error') await nativeRename(from, to, ...rest);
    throw Object.assign(Error('Constructed kind write failure'), { code: 'EIO' });
  }
  return nativeRename(from, to, ...rest);
};
// safePath inspects the final kinds path on every platform, even when absent.
else fs.lstat = async (path, ...rest) => {
  if (!injected && String(path) === process.env.SEK_KIND_PATH) {
    const bytes = await fs.readFile(process.env.SEK_COURSE_RECORD);
    await fs.writeFile(process.env.SEK_COURSE_RECORD, Buffer.concat([bytes, Buffer.from(' ')]));
    await fs.writeFile(process.env.SEK_INJECTION_MARKER, 'injected');
    injected = true;
  }
  return nativeLstat(path, ...rest);
}; syncBuiltinESMExports();`);
  const peer = await w.connect({ observer, env: { SEK_KIND_FAILURE: failure, SEK_KIND_PATH: folderKindsFile(w), SEK_COURSE_RECORD: join(w.root, w.course, '_system/kurs.json'), SEK_INJECTION_MARKER: injectionMarker } });
  const request = { course: w.course, name: 'Kind failure fixture', operationId: randomUUID(), kind };
  const reply = await peer.call('course_folder_create', request);
  if (failure === 'changed binding') assert.equal(await readFile(injectionMarker, 'utf8'), 'injected');
  assert.equal(reply.ok, true, JSON.stringify(reply)); assert.equal(reply.state, 'confirmed');
  assert.equal(reply.kindRecorded, failure === 'published write error');
  if (failure === 'published write error') {
    assert.equal(reply.kind, kind);
    assert.deepEqual(JSON.parse(await readFile(folderKindsFile(w))), { format: 'sek-folder-kinds-1', folders: { [request.name]: kind } });
  } else {
    assert.equal(Object.hasOwn(reply, 'kind'), false);
    assert.match(reply.personTexts.en, /folder.*created and can be used.*kind could not be confirmed as recorded/);
    assert.match(reply.personTexts.sv, /Mappen har skapats och kan användas.*gick inte att bekräfta att typen registrerades/);
  }
  assert.ok((await lstat(join(w.root, w.course, request.name))).isDirectory());
  const record = JSON.parse(await readFile(join(w.root, '_system/own-work/folders', `${request.operationId}.json`)));
  assert.equal(record.state, 'confirmed'); assert.ok(record.identity);
  if (failure === 'write error') assert.deepEqual(await readFile(folderKindsFile(w)), existing);
  else if (failure === 'changed binding') await assert.rejects(readFile(folderKindsFile(w)), { code: 'ENOENT' });
});

for (const earlier of [false, true]) test(`course overview reads every layout-${earlier ? '1' : '2'} kind without changing the study folder`, async t => {
  const w = await courseWorkspace(t, 'Fabricated overview course', earlier), kinds = await declaredKinds();
  const before = await snapshotWithoutCallLog(w.root);
  const reply = await w.call('course_overview', { course: w.course });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  assert.equal(reply.course, w.course); assert.equal(reply.layout, earlier ? '1' : '2');
  assert.equal(reply.folderKindsReadable, true); assert.deepEqual(reply.ownFolders, []);
  assert.deepEqual(reply.kinds.map(({ id, name, description, folder, present }) => ({ id, name, description, folder, present })),
    kinds.map(({ id, name, description, folder, earlierFolder }) => ({ id, name, description,
      folder: earlier ? earlierFolder ?? null : folder, present: !earlier || !!earlierFolder })));
  for (const kind of reply.kinds) {
    assert.equal(kind.truncated, false);
    if (!earlier && kind.id === 'method') {
      assert.equal(kind.entries.length, 15);
      const entry = kind.entries.find(entry => entry.name === 'foundation.md');
      assert.equal(entry.type, 'file');
      assert.equal((await w.call('file_read_sek', { ref: entry.ref })).ok, true);
    } else if (kind.id === 'saved') {
      assert.deepEqual(kind.entries.map(entry => entry.name), [earlier ? 'avsikt' : 'intentions']);
      assert.equal((await w.call('workspace_tree_sek', { under: kind.entries[0].ref })).ok, true);
    } else if (kind.id === 'manifesto') assert.deepEqual(kind.entries.map(entry => entry.name), [earlier ? 'tidigare' : 'earlier']);
    else assert.deepEqual(kind.entries, []);
  }
  assert.deepEqual(await snapshotWithoutCallLog(w.root), before);
});

test('course overview bounds scanning at 2000 entries even when all names are withheld', async t => {
  const w = await courseWorkspace(t), folder = join(w.root, w.course, 'notes');
  for (let start = 0; start < 2000; start += 50)
    await Promise.all(Array.from({ length: 50 }, (_, index) => mkdir(join(folder, `.Fixture-${start + index}`))));
  const notes = async () => (await w.call('course_overview', { course: w.course })).kinds.find(kind => kind.id === 'notes');
  let listed = await notes();
  assert.deepEqual(listed.entries, []); assert.equal(listed.truncated, false);
  await mkdir(join(folder, '.Fixture-extra'));
  const before = await snapshotWithoutCallLog(w.root);
  listed = await notes();
  assert.deepEqual(listed.entries, []); assert.equal(listed.truncated, true);
  assert.deepEqual(await snapshotWithoutCallLog(w.root), before);
});

test('course overview expands at most 200 own folders and reports omitted folders', async t => {
  const w = await courseWorkspace(t), course = join(w.root, w.course);
  for (let start = 0; start < 200; start += 50)
    await Promise.all(Array.from({ length: 50 }, (_, index) => mkdir(join(course, `Fixture-${String(start + index).padStart(3, '0')}`))));
  let reply = await w.call('course_overview', { course: w.course });
  assert.equal(reply.ownFolders.length, 200); assert.equal(reply.ownFoldersTruncated, false);
  await mkdir(join(course, 'Fixture-200'));
  const before = await snapshotWithoutCallLog(w.root);
  reply = await w.call('course_overview', { course: w.course });
  assert.equal(reply.ownFolders.length, 200); assert.equal(reply.ownFoldersTruncated, true);
  assert.deepEqual(reply.ownFolders.map(row => row.folder), Array.from({ length: 200 }, (_, index) => `Fixture-${String(index).padStart(3, '0')}`));
  assert.deepEqual(await snapshotWithoutCallLog(w.root), before);
});

test('course overview orders saved entries by newest date then name and truncates only above 100', async t => {
  const w = await courseWorkspace(t), folder = join(w.root, w.course, 'saved');
  await rm(join(folder, 'intentions'), { recursive: true });
  for (const [name, date] of [['Older.md', '2026-01-01'], ['Beta.md', '2026-02-01'], ['Alpha.md', '2026-02-01']]) {
    const path = join(folder, name); await writeFile(path, 'Fabricated overview bytes.\n');
    await utimes(path, new Date(date), new Date(date));
  }
  let saved = (await w.call('course_overview', { course: w.course })).kinds.find(kind => kind.id === 'saved');
  assert.deepEqual(saved.entries.map(entry => entry.name), ['Alpha.md', 'Beta.md', 'Older.md']);
  assert.deepEqual(saved.entries[0], { name: 'Alpha.md', type: 'file', modifiedAt: '2026-02-01T00:00:00.000Z',
    ref: workspaceReadRef(`${w.course}/saved/Alpha.md`) });
  for (let index = 0; index < 97; index++) await writeFile(join(folder, `Fixture-${String(index).padStart(3, '0')}.txt`), 'Fabricated.\n');
  saved = (await w.call('course_overview', { course: w.course })).kinds.find(kind => kind.id === 'saved');
  assert.equal(saved.entries.length, 100); assert.equal(saved.truncated, false);
  await writeFile(join(folder, 'Newest.txt'), 'Fabricated.\n');
  const before = await snapshotWithoutCallLog(w.root);
  saved = (await w.call('course_overview', { course: w.course })).kinds.find(kind => kind.id === 'saved');
  assert.equal(saved.entries.length, 100); assert.equal(saved.truncated, true);
  assert.equal(saved.entries.some(entry => entry.name === 'Older.md'), false);
  assert.deepEqual(await snapshotWithoutCallLog(w.root), before);
});

for (const change of ['missing', 'file', 'link']) test(`course overview reports a ${change} kind folder as absent`, async t => {
  const w = await courseWorkspace(t), path = join(w.root, w.course, 'notes');
  await rm(path, { recursive: true });
  if (change === 'file') await writeFile(path, 'Fabricated non-folder.\n');
  if (change === 'link') await symlink(join(w.root, w.course, 'saved'), path, process.platform === 'win32' ? 'junction' : 'dir');
  const before = await snapshotWithoutCallLog(w.root), reply = await w.call('course_overview', { course: w.course });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  assert.deepEqual(reply.kinds.find(kind => kind.id === 'notes'), { id: 'notes', name: 'Notes', description: 'The pupil’s notes for the course.', folder: 'notes',
    present: false, entries: [], truncated: false });
  assert.deepEqual(await snapshotWithoutCallLog(w.root), before);
});

test('course overview includes untyped top-level and recorded nested folders once, retaining missing and unknown kinds', async t => {
  const w = await courseWorkspace(t);
  await mkdir(join(w.root, w.course, 'Untyped fixture'));
  await mkdir(join(w.root, w.course, 'Plain fixture'));
  const made = await w.call('course_folder_create', { course: w.course, folder: 'saved', name: 'Typed fixture', kind: 'notes', operationId: randomUUID() });
  assert.equal(made.state, 'confirmed');
  await writeFile(join(w.root, w.course, 'saved/Typed fixture/Fixture.txt'), 'Fabricated overview text.\n');
  const record = JSON.parse(await readFile(folderKindsFile(w), 'utf8'));
  record.folders['Untyped fixture'] = 'unknown-kind'; record.folders['Deleted fixture'] = 'texts';
  await mkdir(join(w.root, w.course, 'Deleted fixture'));
  await rm(join(w.root, w.course, 'Deleted fixture'), { recursive: true });
  record.folders.saved = 'saved';
  await writeFile(folderKindsFile(w), JSON.stringify(record));
  const before = await snapshotWithoutCallLog(w.root), reply = await w.call('course_overview', { course: w.course });
  assert.equal(reply.folderKindsReadable, true);
  assert.deepEqual(reply.ownFolders.map(({ folder, kind, kindName, present }) => ({ folder, kind, kindName, present })), [
    { folder: 'Deleted fixture', kind: 'texts', kindName: 'Own texts', present: false },
    { folder: 'Plain fixture', kind: null, kindName: null, present: true },
    { folder: 'Untyped fixture', kind: null, kindName: null, present: true },
    { folder: 'saved', kind: 'saved', kindName: 'Saved items', present: true },
    { folder: 'saved/Typed fixture', kind: 'notes', kindName: 'Notes', present: true },
  ]);
  const nested = reply.ownFolders.at(-1);
  assert.equal(nested.entries[0].name, 'Fixture.txt'); assert.equal(nested.truncated, false);
  assert.equal((await w.call('file_read_sek', { ref: nested.entries[0].ref })).ok, true);
  assert.deepEqual(await snapshotWithoutCallLog(w.root), before);
});

for (const damage of ['invalid-json', 'invalid-schema', 'directory', 'link']) test(`course overview keeps untyped folders when the kinds record is ${damage}`, async t => {
  const w = await courseWorkspace(t);
  await mkdir(join(w.root, w.course, 'Untyped fixture'));
  const path = folderKindsFile(w);
  if (damage === 'directory') await mkdir(path);
  else if (damage === 'link') try {
    await symlink(join(w.root, w.course, '_system/kurs.json'), path);
  } catch (error) {
    if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
    t.diagnostic('Windows file symlink creation was refused with EPERM: the required privilege is unavailable.');
    t.skip('Windows file symlink privilege is unavailable (EPERM)');
    return;
  }
  else await writeFile(path, damage === 'invalid-json' ? '{' : JSON.stringify({ format: 'wrong', folders: { 'Untyped fixture': 'notes' } }));
  const before = await snapshotWithoutCallLog(w.root), reply = await w.call('course_overview', { course: w.course });
  assert.equal(reply.ok, true, JSON.stringify(reply)); assert.equal(reply.folderKindsReadable, false);
  assert.deepEqual(reply.ownFolders, [{ folder: 'Untyped fixture', kind: null, kindName: null, present: true, entries: [], truncated: false }]);
  assert.deepEqual(await snapshotWithoutCallLog(w.root), before);
});

for (const name of ['.hidden', '11111111-1111-4111-8111-111111111111.json.pending-22222222-2222-4222-8222-222222222222', '_system', '.DS_Store', '._Fixture']) test(`course overview withholds ${name} from entries and own folders`, async t => {
  const w = await courseWorkspace(t);
  for (const parent of ['', 'saved']) await mkdir(join(w.root, w.course, parent, name), { recursive: true });
  const before = await snapshotWithoutCallLog(w.root), reply = await w.call('course_overview', { course: w.course });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  assert.equal(reply.ownFolders.some(row => row.folder === name), false);
  assert.equal(reply.kinds.find(kind => kind.id === 'saved').entries.some(entry => entry.name === name), false);
  assert.deepEqual(await snapshotWithoutCallLog(w.root), before);
});

for (const change of ['not-course', 'renamed', 'unknown-layout']) test(`course overview reuses the course refusal for ${change} without writes`, async t => {
  const w = await courseWorkspace(t); let course = w.course;
  if (change === 'not-course') course = 'Eget material';
  if (change === 'renamed') { course = 'kurser/Fabricated renamed course'; await rename(join(w.root, w.course), join(w.root, course)); }
  if (change === 'unknown-layout') {
    const path = join(w.root, course, '_system/kurs.json'), record = JSON.parse(await readFile(path, 'utf8'));
    await writeFile(path, JSON.stringify({ ...record, layout: '3' }));
  }
  const before = await snapshotWithoutCallLog(w.root), reply = await w.call('course_overview', { course });
  assert.equal(reply.code, change === 'renamed' ? 'COURSE_RENAMED' : 'COURSE_DESTINATION_REFUSED', JSON.stringify(reply));
  assert.equal(reply.effect, 'none'); assert.deepEqual(await snapshotWithoutCallLog(w.root), before);
});

test('course overview call logging records the tool without file names or paths', async t => {
  const w = await courseWorkspace(t);
  assert.equal((await w.call('course_overview', { course: w.course })).ok, true);
  await w.client.close();
  const rows = (await readFile(join(w.root, '_system/logs/calls.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  const row = rows.find(row => row.tool === 'course_overview');
  assert.ok(row); assert.equal(Object.hasOwn(row, 'path'), false);
  assert.equal(JSON.stringify(row).includes(w.course), false);
  assert.equal(JSON.stringify(row).includes('foundation.md'), false);
});

test('course overview remains declared and read-only in an older study folder', async t => {
  const w = await courseWorkspace(t);
  await mkdir(join(w.root, '_system/own-work/created'), { recursive: true });
  await writeFile(join(w.root, '_system/own-work/created', `${randomUUID()}.json`), JSON.stringify({ format: 1 }));
  const restarted = await w.connect();
  const described = await restarted.describe();
  assert.ok(described.personTexts.olderStudyFolder);
  assert.ok(described.scopes.flatMap(scope => scope.operations ?? []).some(operation => operation.tool === 'course_overview' && operation.kind === 'read'));
  const before = await snapshotWithoutCallLog(w.root);
  assert.equal((await restarted.call('course_overview', { course: w.course })).ok, true);
  assert.deepEqual(await snapshotWithoutCallLog(w.root), before);
});

test('course saves share unchanged creation-record validation and revalidate changed records', async t => {
  const w = await courseWorkspace(t);
  const request = { workspaceRef: w.workspaceId, name: 'Fabricated cache peer', operationId: randomUUID() };
  const question = await w.call('init_course', request);
  const second = await w.call('init_course', { ...request, confirm: question.confirmation.token });
  const seed = await w.call('own_work_create', { operationId: randomUUID(), title: 'Fabricated cache seed', text: 'Constructed seed.\n' });
  const observer = join(w.parent, 'creation-validation-observer.mjs'), readings = join(w.parent, 'creation-readings.jsonl');
  await writeFile(observer, `import { OwnWorkStore } from ${JSON.stringify(pathToFileURL(join(process.cwd(), 'dist/own-work-store.js')).href)};
import { appendFile } from 'node:fs/promises';
const original = OwnWorkStore.prototype.createdRecord;
OwnWorkStore.prototype.createdRecord = async function(path, ...args) {
  await appendFile(process.env.SEK_CREATION_READINGS, JSON.stringify(path) + '\\n');
  return original.call(this, path, ...args);
};`);
  const peer = await w.connect({ observer, env: { SEK_CREATION_READINGS: readings } });
  const save = course => peer.call('own_work_create', { course, folder: 'notes', operationId: randomUUID(),
    title: 'Fabricated cached course note', text: 'Constructed cache text.\n' });
  assert.equal((await save(w.course)).state, 'confirmed');
  const record = join(w.root, '_system/own-work/created', `${seed.operationId}.json`);
  const count = async () => (await readFile(readings, 'utf8')).trim().split('\n').map(JSON.parse).filter(path => path === record).length;
  assert.equal(await count(), 1);
  assert.equal((await save(second.course.folder)).state, 'confirmed');
  assert.equal(await count(), 1, 'The other course reuses validation of the unchanged study-wide record');
  const retained = await readFile(record);
  await writeFile(record, Buffer.alloc(retained.length, 120));
  const refused = await save(w.course);
  assert.equal(refused.code, 'UNREADABLE_OPERATION', JSON.stringify(refused));
  assert.equal(await count(), 2, 'A changed record still passes the complete validation');
});


test('own-work lists page 388 notes in stable path order without gaps or duplicate rows', async t => {
  const w = await courseWorkspace(t, 'Fabricated paging course'), folder = 'notes';
  const expected = [];
  for (let index = 387; index >= 0; index--) {
    const name = `Note-${String(index).padStart(3, '0')}.md`;
    const document = createOwnDocument({ title: `Note ${index}`, text: 'Constructed paged note.\n', operationId: randomUUID() },
      { id: randomUUID(), actor: 'learner', at: '2026-11-05T00:00:00.000Z', writer: 'sekundanten fixture' });
    await writeFile(join(w.root, w.course, folder, name), document.bytes);
    expected.push(`${w.course}/${folder}/${name}`);
  }
  const args = { workspaceId: w.workspaceId, course: w.course, folder }, paths = [], sizes = [];
  let cursor;
  do {
    const reply = await w.client.callTool({ name: 'own_work_list', arguments: { ...args, ...(cursor ? { cursor } : {}) } });
    const page = reply.structuredContent;
    assert.equal(page.ok, true, JSON.stringify(page));
    assert.ok(reply.content[0].text.length < 40000, `Page text has ${reply.content[0].text.length} characters`);
    assert.equal(page.documents.length, paths.length < 300 ? 100 : 88);
    sizes.push(reply.content[0].text.length);
    paths.push(...page.documents.map(row => row.path));
    assert.equal(page.truncated, paths.length < 388);
    if (page.truncated) assert.equal(typeof page.nextCursor, 'string');
    cursor = page.nextCursor;
  } while (cursor);
  assert.deepEqual(paths, expected.sort());
  assert.equal(new Set(paths).size, 388);
  t.diagnostic(`Own-work page text sizes: ${sizes.join(', ')} characters`);
  const refused = await w.call('own_work_list', { ...args, cursor: 'invalid-cursor' });
  assert.equal(refused.code, 'INVALID_INPUT');
  assert.equal(refused.effect, 'none');
  const two = await w.call('own_work_list', { ...args, limit: 2 });
  assert.equal(two.documents.length, 2); assert.equal(two.truncated, true);
  assert.equal((await w.call('own_work_list', { ...args, limit: 3, cursor: two.nextCursor })).code, 'INVALID_INPUT');
});


test('bare course names select the canonical destination for overview and saving', async t => {
  const w = await courseWorkspace(t, 'Fabricated bare course'), course = w.course.slice('kurser/'.length);
  const overview = await w.call('course_overview', { course });
  assert.equal(overview.ok, true, JSON.stringify(overview)); assert.equal(overview.course, w.course);
  const saved = await w.call('own_work_create', { course, folder: 'notes', operationId: randomUUID(),
    title: 'Fabricated bare note', text: 'Constructed bare destination.\n' });
  assert.equal(saved.state, 'confirmed', JSON.stringify(saved));
  assert.equal(saved.folder, `${w.course}/notes`); assert.equal(saved.receipt.course, w.course);
  assert.equal(saved.receipt.folder, 'notes');
  const listed = await w.call('own_work_list', { workspaceId: w.workspaceId, course, folder: 'notes' });
  assert.deepEqual(listed.documents.map(row => row.target), [saved.target]);
  assert.equal(listed.documents[0].path, `${w.course}/notes/${saved.name}`);
  assert.equal((await w.call('operation_lookup_sek', { operationId: saved.operationId })).receipt.course, w.course);
  for (const invalid of ['bad:name', 'bad\\name']) {
    const before = await snapshotWithoutCallLog(w.root);
    assert.equal((await w.call('course_overview', { course: invalid })).code, 'COURSE_DESTINATION_REFUSED');
    assert.equal((await w.call('own_work_create', { course: invalid, folder: 'notes', operationId: randomUUID(), title: 'Never saved', text: 'Constructed refusal.\n' })).code, 'COURSE_DESTINATION_REFUSED');
    assert.deepEqual(await snapshotWithoutCallLog(w.root), before);
  }
});

test('bare course aliases normalise before checking the 64-character boundary', async t => {
  // Leave room for method publication temporaries below the Windows path limit.
  const f = await logFixture(t, { fixturePrefix: 'b-' }), setup = await f.initialise(), name = 'é'.repeat(64);
  const request = { workspaceRef: setup.workspace.ref, name, operationId: randomUUID() };
  const question = await f.call('init_course', request);
  const created = await f.call('init_course', { ...request, confirm: question.confirmation.token });
  // Fixed status and declared layout steps only; the root is redacted and strings are bounded.
  const diagnostic = JSON.stringify({ ok: created.ok, code: created.code, effect: created.effect, step: created.step },
    (_key, value) => typeof value === 'string' ? value.replaceAll(f.root, '<workspace>').replace(/[^\x20-\x7e]/g, '?').slice(0, 120) : value);
  assert.equal(created.ok, true, diagnostic);
  for (const alias of [name, name.normalize('NFD')]) {
    const overview = await f.call('course_overview', { course: alias });
    assert.equal(overview.ok, true, JSON.stringify(overview)); assert.equal(overview.course, `kurser/${name}`);
    const saved = await f.call('own_work_create', { course: alias, folder: 'notes', operationId: randomUUID(),
      title: 'Fabricated boundary alias', text: 'Constructed boundary alias text.\n' });
    assert.equal(saved.state, 'confirmed', JSON.stringify(saved));
    assert.equal(saved.folder, `kurser/${name}/notes`); assert.equal(saved.receipt.course, `kurser/${name}`);
  }
});

test('a course named mallar cannot redirect the top-level template listing', async t => {
  const f = await logFixture(t), setup = await f.initialise();
  const args = { under: workspaceReadRef('mallar') }, before = await f.call('workspace_tree_sek', args);
  assert.equal(before.ok, true);
  // Provision an earlier course fixture; new courses correctly refuse mallar as a name.
  const request = { workspaceRef: setup.workspace.ref, name: 'Fabricated earlier course', operationId: randomUUID() };
  const question = await f.call('init_course', request);
  assert.equal((await f.call('init_course', { ...request, confirm: question.confirmation.token })).ok, true);
  await rename(join(f.root, 'kurser', request.name), join(f.root, 'kurser/mallar'));
  const path = join(f.root, 'kurser/mallar/_system/kurs.json'), record = JSON.parse(await readFile(path, 'utf8'));
  await writeFile(path, JSON.stringify({ ...record, name: 'Fabricated renamed course' }));
  const internal = await OwnWorkStore.connectFolder(f.root, 'Eget material', setup.workspace.ref);
  await assert.rejects(internal.atLocation({ course: 'mallar' }), { code: 'COURSE_DESTINATION_REFUSED' });
  const listed = await f.call('workspace_tree_sek', args);
  assert.equal(listed.ok, true, JSON.stringify(listed));
  assert.deepEqual(listed.entries, before.entries); assert.equal(listed.withheld, before.withheld);
  const read = await f.call('file_read_sek', { ref: workspaceReadRef('mallar/foundation.md') });
  assert.equal(read.ok, true, JSON.stringify(read));
  assert.equal(read.content, await readFile(join(f.root, 'mallar/foundation.md'), 'utf8'));
});
