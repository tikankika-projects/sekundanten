import { testTime } from './time.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { copyFile, lstat, mkdir, readFile, readdir, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { WorkspaceInit } from '../dist/init-workspace.js';
import { OwnWorkStore } from '../dist/own-work-store.js';
import { createOwnDocument } from '../dist/own-work-document.js';
import { loadCourseKinds } from '../dist/course-kinds.js';
import { workspaceReadRef } from '../dist/workspace-read.js';
import { retryFilesystem } from '../dist/platform.js';
import { cleanupAfterTest, checkoutDiagnostics, credentialEnvironment, temporaryDirectory, snapshotWithoutCallLog } from './helpers.mjs';
import { logFixture } from './log-fixture.mjs';

async function courseWorkspace(t, name = 'Fabricated course', earlier = false) {
  const parent = await temporaryDirectory(t, 'sek-course-save-');
  const root = join(parent, 'study'), state = join(parent, 'state');
  const init = await WorkspaceInit.configure(process.cwd(), parent, 'fixture', { stateDir: state });
  const asked = await init.run({ location: root });
  const created = await init.run({ location: root, confirm: asked.confirmation.token });
  assert.equal(created.ok, true);
  const logs = await checkoutDiagnostics(t, 'course-save');
  async function connect({ observer, env = {}, language, route = 'client' } = {}) {
    const transport = new StdioClientTransport({ command: process.execPath,
      args: [...observer ? ['--import', pathToFileURL(observer).href] : [], join(process.cwd(), 'dist/index.js'), '--bundle', join(process.cwd(), 'method-manifest.json'),
        '--workspace-parent', parent, '--log-dir', logs, '--route', route, '--client-label', route === 'shell' ? 'fixture-course' : 'course-save-fixture'],
      env: { ...process.env, SEKUNDANTEN_STATE_DIR: state, ...env }, stderr: 'pipe' });
    transport.stderr.on('data', () => {});
    const client = new Client({ name: 'course-save-fixture', version: '1' }, language
      ? { capabilities: { experimental: { 'nova-ps-extension': { personLanguage: language } } } } : undefined);
    cleanupAfterTest(t, () => client.close(), 'close');
    await client.connect(transport);
    return { client, transport, describe: async () => (await connect({ route: 'shell', env: await credentialEnvironment(t) })).call('describe_workspace_sek'), call: async (name, args) => {
      const reply = await client.callTool({ name, arguments: args });
      assert.ok(reply.structuredContent, JSON.stringify(reply));
      return reply.structuredContent;
    } };
  }
  const sdk = await connect();
  if (earlier) {
    // Keep legacy reserved-folder checks on a hand-built layout-1 course.
    const course = `kurser/${name}`;
    for (const folder of ['metod', 'kontext', 'manifest/tidigare', 'sparat/avsikt', 'anteckningar', '_system/logs'])
      await mkdir(join(root, course, folder), { recursive: true });
    await writeFile(join(root, course, '_system/kurs.json'), JSON.stringify({ format: 'sek-course-1', name,
      workspace: created.workspace.ref, createdAt: '2026-01-01T00:00:00.000Z', copies: [] }) + '\n');
    return { ...sdk, root, parent, connect, workspaceId: created.workspace.ref, course };
  }
  const request = { workspaceRef: created.workspace.ref, name, operationId: randomUUID() };
  const question = await sdk.call('init_course', request);
  const made = await sdk.call('init_course', { ...request, confirm: question.confirmation.token });
  assert.equal(made.ok, true, JSON.stringify(made));
  return { ...sdk, root, parent, connect, workspaceId: created.workspace.ref, course: made.course.folder };
}

for (const earlier of [true, false]) {
  const label = earlier ? 'an older' : 'a new';
  test(`${label} course keeps saving, reading, editing and folder creation in its own layout`, async t => {
    const w = await courseWorkspace(t, 'Fabricated layout course', earlier);
    const folders = earlier ? ['sparat', 'sparat/avsikt', 'anteckningar'] : ['saved', 'saved/intentions', 'notes'];
    // Names reserved by the other layout remain the learner's own choices.
    for (const name of earlier ? ['method', 'context', 'manifesto'] : ['metod']) {
      const request = { course: w.course, name, operationId: randomUUID() };
      const made = await w.call('course_folder_create', request);
      assert.equal(made.state, 'confirmed', JSON.stringify(made));
      assert.deepEqual((await w.call('course_folder_create', request)).receipt, made.receipt);
      assert.deepEqual((await w.call('operation_lookup_sek', { operationId: request.operationId })).receipt, made.receipt);
      folders.push(name);
    }
    for (const folder of folders) {
      const location = { course: w.course, folder };
      const saved = await w.call('own_work_create', { ...location, operationId: randomUUID(),
        title: 'Fabricated layout note', text: 'Constructed layout text.\n' });
      assert.equal(saved.state, 'confirmed', JSON.stringify(saved));
      const listed = await w.call('own_work_list', { ...location, workspaceId: w.workspaceId });
      assert.deepEqual(listed.documents.map(row => row.target), [saved.target]);
      const read = await w.call('own_work_read', { ...location, target: saved.target });
      assert.equal(read.document.blocks[0].text, 'Constructed layout text.\n');
      const changed = await w.call('own_work_commit', { ...location, target: saved.target, operationId: randomUUID(),
        expectedRevision: read.document.revision, changes: { blocks: [{ id: read.document.blocks[0].id, text: 'Revised layout text.\n' }] } });
      assert.equal(changed.state, 'confirmed', JSON.stringify(changed));
      assert.equal((await w.call('own_work_read', { ...location, target: saved.target })).document.blocks[0].text, 'Revised layout text.\n');
      assert.equal((await w.call('course_folder_create', { ...location, name: 'Fabricated nested folder', operationId: randomUUID() })).state, 'confirmed');
    }
  });

  for (const name of earlier ? ['metod', 'kontext', 'manifest', '_system'] : ['method', 'context', 'manifesto', '_system']) {
    test(`${label} course refuses saving and folder creation in its reserved ${name} without effect`, async t => {
      const w = await courseWorkspace(t, 'Fabricated protected course', earlier);
      const before = await snapshotWithoutCallLog(w.root);
      for (const [tool, args] of [
        ['own_work_create', { folder: name, title: 'Never saved', text: 'Constructed refused text.\n' }],
        ['course_folder_create', { name }],
        ['course_folder_create', { folder: name, name: 'Never created' }],
      ]) {
        const refused = await w.call(tool, { course: w.course, operationId: randomUUID(), ...args });
        assert.equal(refused.ok, false, JSON.stringify(refused));
        assert.equal(refused.effect, 'none');
        assert.deepEqual(await snapshotWithoutCallLog(w.root), before);
      }
    });
  }
}

test('repeating init_course on an older course answers existing without changing it', async t => {
  const name = 'Fabricated earlier course', w = await courseWorkspace(t, name, true);
  const before = await snapshotWithoutCallLog(w.root);
  const reply = await w.call('init_course', { workspaceRef: w.workspaceId, name, operationId: randomUUID() });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  assert.deepEqual(reply.course, { name, folder: w.course, state: 'existing' });
  assert.deepEqual(reply.created, []);
  assert.deepEqual(await snapshotWithoutCallLog(w.root), before);
});

test('an unknown course layout is refused as a destination without effect', async t => {
  const w = await courseWorkspace(t), path = join(w.root, w.course, '_system/kurs.json');
  const record = JSON.parse(await readFile(path, 'utf8'));
  await writeFile(path, JSON.stringify({ ...record, layout: '3' }));
  const before = await snapshotWithoutCallLog(w.root);
  for (const [tool, args] of [
    ['own_work_create', { folder: 'notes', title: 'Never saved', text: 'Constructed refused text.\n' }],
    ['course_folder_create', { name: 'Never created' }],
  ]) {
    const reply = await w.call(tool, { course: w.course, operationId: randomUUID(), ...args });
    assert.equal(reply.code, 'COURSE_DESTINATION_REFUSED', JSON.stringify(reply));
    assert.equal(reply.effect, 'none');
    assert.deepEqual(await snapshotWithoutCallLog(w.root), before);
  }
});

for (const earlier of [true, false]) test(`changing ${earlier ? 'an older' : 'a new'} course layout after selection fails the record digest guard`, async t => {
  const w = await courseWorkspace(t, 'Fabricated selected course', earlier);
  const store = await OwnWorkStore.connectFolder(w.root, 'Eget material', w.workspaceId);
  const selected = await store.atLocation({ course: w.course });
  const path = join(w.root, w.course, '_system/kurs.json'), record = JSON.parse(await readFile(path, 'utf8'));
  if (earlier) record.layout = '2'; else delete record.layout;
  await writeFile(path, JSON.stringify(record));
  const before = await snapshotWithoutCallLog(w.root);
  await assert.rejects(selected.verify(), { code: 'WORKSPACE_BINDING_CHANGED', effect: 'none' });
  assert.deepEqual(await snapshotWithoutCallLog(w.root), before);
});

test('a new course refuses filesystem aliases and case variants of its reserved folders without effect', async t => {
  const w = await courseWorkspace(t);
  assert.equal((await w.call('course_folder_create', { course: w.course, folder: 'notes',
    name: 'Fabricated existing folder', operationId: randomUUID() })).state, 'confirmed');
  const before = await snapshotWithoutCallLog(w.root);
  for (const folder of ['METHOD', 'CONTEXT', 'MANIFESTO', 'manifeſto', 'manifeﬅo', 'manifeﬆo', '_SYSTEM', 'SAVED', 'NOTES']) {
    const reply = await w.call('own_work_create', { course: w.course, folder, operationId: randomUUID(),
      title: 'Alias refusal fixture', text: 'Never published through an alias.\n' });
    assert.equal(reply.ok, false, JSON.stringify({ folder, reply }));
    assert.equal(reply.effect, 'none');
    assert.deepEqual(await snapshotWithoutCallLog(w.root), before);
  }
  for (const name of ['METHOD', 'CONTEXT', 'MANIFESTO', '_SYSTEM', 'manifeſto', 'manifeﬅo', 'manifeﬆo']) {
    // Only a filesystem alias is reserved; a distinct real spelling stays available to the learner.
    if (name.startsWith('manife') && !await lstat(join(w.root, w.course, name)).catch(error => {
      if (error.code === 'ENOENT') return undefined; throw error;
    })) continue;
    const reply = await w.call('course_folder_create', { course: w.course, name, operationId: randomUUID() });
    assert.equal(reply.ok, false, JSON.stringify(reply));
    assert.equal(reply.effect, 'none');
    assert.deepEqual(await snapshotWithoutCallLog(w.root), before);
  }
});

for (const copied of ['before', 'after']) test(`a fresh edit of a course copy made ${copied} publication leaves the original pending history in its own location`, { timeout: testTime(60000) }, async t => {
  const w = await courseWorkspace(t), location = { course: w.course, folder: 'notes' };
  const setup = { workspaceRef: w.workspaceId, name: 'Fabricated second course', operationId: randomUUID() };
  const question = await w.call('init_course', setup);
  const second = await w.call('init_course', { ...setup, confirm: question.confirmation.token });
  assert.equal(second.ok, true, JSON.stringify(second));
  const otherLocation = { course: second.course.folder, folder: 'notes' };
  const saved = await w.call('own_work_create', { ...location, operationId: randomUUID(), title: 'Copied course fixture', text: 'Original fabricated text.\n' });
  const original = join(w.root, saved.folder, saved.name), copy = join(w.root, otherLocation.course, otherLocation.folder, saved.name);
  if (copied === 'before') await copyFile(original, copy);
  const document = (await w.call('own_work_read', { ...location, target: saved.target })).document;
  const ready = join(w.parent, 'edit-published'), observer = join(w.parent, 'edit-observer.mjs');
  await writeFile(observer, `import fs from 'node:fs/promises'; import { resolve } from 'node:path'; import { syncBuiltinESMExports } from 'node:module';
const rename = fs.rename;
fs.rename = async (from, to, ...rest) => {
  const result = await rename(from, to, ...rest);
  if (resolve(to) === process.env.SEK_COURSE_EDIT) {
    await fs.writeFile(process.env.SEK_COURSE_READY, 'published'); await new Promise(() => {});
  }
  return result;
}; syncBuiltinESMExports();`);
  const victim = await w.connect({ observer, env: { SEK_COURSE_EDIT: original, SEK_COURSE_READY: ready } });
  const pending = { ...location, target: saved.target, operationId: randomUUID(), expectedRevision: saved.revision,
    changes: { blocks: [{ id: document.blocks[0].id, text: 'Published fabricated revision.\n' }] } };
  const interrupted = victim.call('own_work_commit', pending).catch(() => undefined);
  const deadline = Date.now() + testTime(10000);
  while (!await lstat(ready).then(() => true, () => false)) { assert.ok(Date.now() < deadline, 'The original edit did not publish'); await pause(10); }
  process.kill(victim.transport.pid, 'SIGKILL'); await interrupted; await victim.client.close();
  const originalBytes = await readFile(original);
  if (copied === 'after') await copyFile(original, copy);
  const journal = join(w.root, '_system/own-work/journal', `${pending.operationId}.json`), retained = await readFile(journal);
  assert.equal(JSON.parse(retained).state, 'prepared');
  const current = (await w.call('own_work_read', { ...otherLocation, target: saved.target })).document;
  const edited = await w.call('own_work_commit', { ...otherLocation, target: saved.target, operationId: randomUUID(), expectedRevision: current.revision,
    changes: { properties: { set: { title: 'Chosen copy title' } } } });
  assert.equal(edited.state, 'confirmed', JSON.stringify(edited));
  assert.deepEqual(await readFile(journal), retained, 'A copy in another location must not settle the original history');
  assert.deepEqual(await readFile(original), originalBytes, 'The original published text is retained');
  assert.equal((await w.call('own_work_read', { ...otherLocation, target: saved.target })).document.properties.title, 'Chosen copy title');
  assert.equal((await w.call('own_work_operation_recover', { ...location, target: saved.target, operationId: pending.operationId })).state, 'confirmed');
  for (const [course, expected] of [[w.course, 1], [otherLocation.course, 0]]) {
    const events = (await readFile(join(w.root, course, '_system/logs/events.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
    assert.equal(events.filter(row => row.operationId === pending.operationId).length, expected);
  }
});

for (const tool of ['own_work_create', 'own_work_commit', 'course_folder_create']) test(`a course renamed and its old path reused immediately after ${tool} publication reports an unknown effect`, async t => {
  const w = await courseWorkspace(t), location = { course: w.course, folder: 'saved' };
  const title = 'Renamed publication fixture', path = join(w.root, w.course, 'saved', tool === 'course_folder_create' ? 'Chosen folder' : `${title}.md`);
  let request = { ...location, operationId: randomUUID(), title, text: 'Published fabricated text.\n' };
  if (tool === 'own_work_commit') {
    const saved = await w.call('own_work_create', request);
    request = { ...location, operationId: randomUUID(), target: saved.target, expectedRevision: saved.revision,
      changes: { properties: { set: { title: 'Published revised title' } } } };
  } else if (tool === 'course_folder_create') request = { ...location, operationId: randomUUID(), name: 'Chosen folder' };
  const moved = join(w.root, 'kurser', 'Moved fabricated course'), observer = join(w.parent, 'rename-course-observer.mjs');
  const action = tool === 'own_work_create' ? 'link' : tool === 'own_work_commit' ? 'rename' : 'mkdir';
  await writeFile(observer, `import fs from 'node:fs/promises'; import { syncBuiltinESMExports } from 'node:module';
import { retryFilesystem } from ${JSON.stringify(new URL('../dist/platform.js', import.meta.url).href)};
const native = fs[${JSON.stringify(action)}], rename = fs.rename;
fs[${JSON.stringify(action)}] = async (...args) => {
  const result = await native(...args);
  const destination = ${action === 'mkdir' ? 'args[0]' : 'args[1]'};
  if (await fs.realpath(destination).catch(() => '') === process.env.SEK_PUBLICATION_PATH) {
    await retryFilesystem(() => rename(process.env.SEK_COURSE_FROM, process.env.SEK_COURSE_TO));
    await fs.mkdir(process.env.SEK_COURSE_FROM + '/saved' + ${JSON.stringify(tool === 'course_folder_create' ? '/Chosen folder' : '')}, { recursive: true });
  }
  return result;
}; syncBuiltinESMExports();`);
  const peer = await w.connect({ observer, env: { SEK_PUBLICATION_PATH: path, SEK_COURSE_FROM: join(w.root, w.course), SEK_COURSE_TO: moved } });
  const reply = await peer.call(tool, request);
  assert.equal(reply.ok, false, JSON.stringify(reply));
  assert.equal(reply.effect, 'unknown', JSON.stringify(reply));
  for (const language of ['sv', 'en']) {
    assert.match(reply.personTexts[language], language === 'sv' ? /bekräfta|bekräftas/ : /confirm/);
    assert.doesNotMatch(reply.personTexts[language], /Nothing has changed|No change was made|Inget har ändrats|Ingen ändring utfördes/);
  }
  const published = join(moved, 'saved', tool === 'course_folder_create' ? 'Chosen folder' : `${title}.md`);
  if (tool === 'course_folder_create') assert.ok((await lstat(published)).isDirectory());
  else assert.match(await readFile(published, 'utf8'), tool === 'own_work_commit' ? /Published revised title/ : /Published fabricated text/);
});

test('real process saves, lists, reads, changes and looks up work in a course without changing the default destination', async t => {
  const w = await courseWorkspace(t), location = { course: w.course, folder: 'saved/intentions' };
  const request = { ...location, operationId: randomUUID(), title: 'Fabricated essay', text: 'Constructed course text.\n' };
  const saved = await w.call('own_work_create', request);
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal(saved.folder, `${w.course}/saved/intentions`);
  assert.equal(saved.receipt.course, w.course);
  assert.equal(saved.receipt.folder, location.folder);
  assert.deepEqual(await readdir(join(w.root, 'Eget material')), []);
  const path = join(w.root, saved.folder, saved.name), original = await readFile(path);
  assert.deepEqual((await w.call('own_work_create', request)).receipt, saved.receipt);
  const list = await w.call('own_work_list', { ...location, workspaceId: w.workspaceId });
  assert.equal(list.documents.length, 1);
  assert.deepEqual(list.documents[0].target, saved.target);
  assert.deepEqual((await w.call('own_work_list', { workspaceId: w.workspaceId })).documents, []);
  const read = await w.call('own_work_read', { ...location, target: saved.target });
  assert.equal(read.document.revision, saved.revision);
  const second = await w.call('own_work_create', { ...request, operationId: randomUUID() });
  assert.equal(second.name, 'Fabricated essay 2.md');
  assert.deepEqual(await readFile(path), original, 'a name clash must preserve the existing text');
  const edit = { ...location, target: saved.target, operationId: randomUUID(), expectedRevision: saved.revision,
    changes: { blocks: [{ id: read.document.blocks[0].id, text: 'Revised fabricated text.\n' }] } };
  const changed = await w.call('own_work_commit', edit);
  assert.equal(changed.state, 'confirmed', JSON.stringify(changed));
  assert.equal(changed.receipt.course, w.course);
  assert.equal(changed.receipt.folder, location.folder);
  assert.notDeepEqual(await readFile(path), original);
  const conflict = await w.call('own_work_commit', { ...edit, operationId: randomUUID() });
  assert.equal(conflict.code, 'CONFLICT');
  const journal = join(w.root, '_system/own-work/journal', `${edit.operationId}.json`);
  const retained = await readFile(journal);
  for (const name of ['own_work_operation_read', 'own_work_operation_recover']) {
    const wrongPlace = await w.call(name, { target: saved.target, operationId: edit.operationId });
    assert.equal(wrongPlace.code, 'NOT_FOUND', JSON.stringify(wrongPlace));
    assert.deepEqual(await readFile(journal), retained, 'another destination must not mark course work as deleted');
  }
  const inspected = await w.call('own_work_operation_read', { ...location, target: saved.target, operationId: edit.operationId });
  assert.deepEqual(inspected.receipt, changed.receipt);
  assert.equal((await w.call('own_work_operation_recover', { ...location, target: saved.target, operationId: edit.operationId })).state, 'confirmed');
  await w.client.close();
  const restarted = await w.connect();
  for (const operationId of [request.operationId, edit.operationId]) {
    const lookup = await restarted.call('operation_lookup_sek', { operationId });
    assert.equal(lookup.ok, true, JSON.stringify(lookup));
    assert.equal(lookup.receipt.course, w.course);
    assert.equal(lookup.receipt.folder, location.folder);
  }
  const defaultSave = await restarted.call('own_work_create', { operationId: randomUUID(), title: 'Carried material', text: 'Constructed reusable text.\n' });
  assert.equal(defaultSave.folder, 'Eget material');
  assert.equal(defaultSave.receipt.folder, null);
  assert.equal((await restarted.call('operation_lookup_sek', { operationId: defaultSave.receipt.operationId })).receipt.folder, null);
});

test('course saving keeps the final start replies truthful before and after context setup in both languages', async t => {
  const w = await courseWorkspace(t), peers = await Promise.all(['sv', 'en'].map(language => w.connect({ language })));
  for (const [index, peer] of peers.entries()) {
    const language = ['sv', 'en'][index], start = await peer.call('sekundanten_start', {});
    assert.match(start.instructions, /next step is init_context_sek/);
    assert.match(start.say[2], language === 'sv' ? /spara arbetet i en kurs.*Utan kursval.*Eget material/ : /save work in a course.*Without a course selection.*Eget material/);
    assert.match(start.loggingNotice[language], language === 'sv' ? /kursens.*_system\/logs/ : /course.*_system\/logs/);
  }
  const args = { workspaceRef: w.workspaceId, operationId: randomUUID() }, question = await w.call('init_context_sek', args);
  assert.equal((await w.call('init_context_sek', { ...args, confirm: question.confirmation.token })).ok, true);
  for (const [index, peer] of peers.entries()) {
    const language = ['sv', 'en'][index], start = await peer.call('sekundanten_start', {});
    assert.doesNotMatch(start.instructions, /init_context_sek/);
    assert.match(start.say[3], language === 'sv' ? /båda dokumenten.*finns/ : /both My direction documents.*there/);
    assert.match(start.say[2], language === 'sv' ? /spara arbetet i en kurs/ : /save work in a course/);
  }
});

test('a fresh course commit diagnoses hand-damaged saved YAML without changing the document or save history', async t => {
  const w = await courseWorkspace(t), location = { course: w.course, folder: 'notes' };
  const saved = await w.call('own_work_create', { ...location, operationId: randomUUID(), title: 'Damaged course fixture', text: 'Constructed retained course text.\n' });
  const document = (await w.call('own_work_read', { ...location, target: saved.target })).document;
  const path = join(w.root, saved.folder, saved.name), original = await readFile(path, 'utf8'), damaged = original.replace(/^title:.*$/m, 'title: [');
  assert.notEqual(damaged, original); await writeFile(path, damaged);
  const before = await snapshotWithoutCallLog(w.root);
  const listed = await w.call('own_work_list', { ...location, workspaceId: w.workspaceId });
  assert.equal(listed.documents.find(row => row.name === saved.name).editable, false);
  const read = await w.call('own_work_read', { ...location, target: saved.target });
  assert.equal(read.code, 'UNREADABLE_DOCUMENT');
  const commit = await w.call('own_work_commit', { ...location, target: saved.target, operationId: randomUUID(), expectedRevision: document.revision,
    changes: { blocks: [{ id: document.blocks[0].id, text: 'Constructed replacement text.\n' }] } });
  assert.equal(commit.code, 'UNREADABLE_DOCUMENT', JSON.stringify(commit)); assert.equal(commit.effect, 'none');
  assert.deepEqual(commit.personTexts, read.personTexts);
  assert.equal(await readFile(path, 'utf8'), damaged);
  assert.deepEqual(await snapshotWithoutCallLog(w.root), before);
});

for (const first of ['own_work_read', 'workspace_tree_sek', 'file_read_sek']) test(`a killed complete course publication is visible on the first ${first} and its replay keeps one course event`, { timeout: testTime(60000) }, async t => {
  const w = await courseWorkspace(t), location = { course: w.course, folder: 'saved' };
  const directory = join(w.root, w.course, 'saved'), ready = join(w.parent, 'publication-ready');
  const existingNames = await readdir(directory);
  const observer = join(w.parent, 'publication-observer.mjs');
  await writeFile(observer, `import fs from 'node:fs/promises'; import { dirname, relative } from 'node:path'; import { syncBuiltinESMExports } from 'node:module';
const link = fs.link;
fs.link = async (from, to, ...rest) => {
  const result = await link(from, to, ...rest);
  if (relative(dirname(await fs.realpath(to)), process.env.SEK_COURSE_DIRECTORY) === '') {
    await fs.writeFile(process.env.SEK_COURSE_READY, 'linked'); await new Promise(() => {});
  }
  return result;
}; syncBuiltinESMExports();`);
  const victim = await w.connect({ observer, env: { SEK_COURSE_DIRECTORY: directory, SEK_COURSE_READY: ready } });
  const request = { ...location, operationId: randomUUID(), title: 'Interrupted course text', text: 'Constructed complete course text.\n' };
  const interrupted = victim.call('own_work_create', request).catch(() => undefined);
  const end = Date.now() + testTime(10000);
  while (!await lstat(ready).then(() => true, () => false)) { assert.ok(Date.now() < end, 'The real course publication link was not reached'); await pause(10); }
  const recordPath = join(w.root, '_system/own-work/created', `${request.operationId}.json`), history = await readFile(recordPath), record = JSON.parse(history);
  const path = join(directory, record.name), bytes = await readFile(path);
  assert.equal((await lstat(path)).nlink, 2);
  process.kill(victim.transport.pid, 'SIGKILL'); await interrupted; await victim.client.close();
  const ref = workspaceReadRef(`${w.course}/saved/${record.name}`);
  const args = first === 'own_work_read' ? { ...location, target: record.target } : first === 'workspace_tree_sek' ? { under: workspaceReadRef(`${w.course}/saved`), depth: 3 } : { ref };
  const reply = await w.call(first, args);
  assert.equal(reply.ok, true, JSON.stringify(reply));
  if (first === 'workspace_tree_sek') assert.ok(reply.entries.some(entry => entry.ref === ref), JSON.stringify(reply));
  else assert.ok(JSON.stringify(reply).includes(request.text.trim()), JSON.stringify(reply));
  assert.deepEqual(await readFile(path), bytes); assert.equal((await lstat(path)).nlink, 1);
  assert.deepEqual(await readFile(recordPath), history, 'Read cleanup must not settle save history');
  const replay = await w.call('own_work_create', request);
  assert.equal(replay.state, 'confirmed', JSON.stringify(replay)); assert.equal(replay.receipt.course, w.course);
  assert.deepEqual((await w.call('own_work_create', request)).receipt, replay.receipt);
  assert.deepEqual((await readdir(directory)).sort(), [...existingNames, record.name].sort());
  const events = (await readFile(join(w.root, w.course, '_system/logs/events.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(events.filter(row => row.operationId === request.operationId).length, 1);
});

test('course folder requests use shared bilingual person wording without internal identifiers', async t => {
  const w = await courseWorkspace(t);
  const refused = await w.call('course_folder_create', { course: w.course, name: 'Fabricated folder', operationId: 'invalid' });
  assert.equal(refused.ok, false); assert.equal(refused.effect, 'none');
  for (const language of ['sv', 'en']) assert.doesNotMatch(refused.personTexts[language], /UUID|operationId|course_folder_create/);
  assert.match(refused.personTexts.en, /Nothing has changed/);
  const describe = await w.describe(), action = describe.actions.find(action => action.name === 'course_folder_create');
  for (const language of ['sv', 'en']) assert.ok(action.description[language]);
});

test('an interrupted course edit leaves folder creation free and a fresh edit closes old uncertainty without a document block', async t => {
  const w = await courseWorkspace(t), location = { course: w.course, folder: 'notes' };
  const saved = await w.call('own_work_create', { ...location, operationId: randomUUID(), title: 'Pending course edit', text: 'Constructed course draft.\n' });
  const pending = { ...location, target: saved.target, operationId: randomUUID(), expectedRevision: saved.revision,
    changes: { properties: { set: { title: 'Unpublished course title' } } } };
  const original = await OwnWorkStore.connectFolder(w.root, 'Eget material', w.workspaceId, phase => {
    if (phase === 'after_prepared') throw Error('Constructed interruption');
  });
  await assert.rejects((await original.atLocation(location)).commit(pending, 'learner'), { effect: 'unknown' });
  const journal = join(w.root, '_system/own-work/journal', `${pending.operationId}.json`), history = await readFile(journal);
  const made = await w.call('course_folder_create', { ...location, name: 'Fresh course folder', operationId: randomUUID() });
  assert.equal(made.state, 'confirmed', JSON.stringify(made));
  assert.deepEqual(await readFile(journal), history, 'Creating a folder must leave an unrelated pending edit alone');
  const path = join(w.root, saved.folder, saved.name), bytes = await readFile(path, 'utf8');
  await writeFile(path, bytes.replace('title: Pending course edit', 'title: Hand-edited course title'));
  const current = (await w.call('own_work_read', { ...location, target: saved.target })).document;
  assert.equal(current.properties.title, 'Hand-edited course title');
  const request = { ...location, target: saved.target, operationId: randomUUID(), expectedRevision: current.revision,
    changes: { properties: { set: { title: 'Fresh chosen course title' } } } };
  const fresh = await w.call('own_work_commit', request);
  assert.equal(fresh.state, 'confirmed', JSON.stringify(fresh));
  assert.equal(fresh.receipt.course, w.course);
  assert.equal(JSON.parse(await readFile(journal, 'utf8')).state, 'unconfirmed');
  assert.equal((await w.call('own_work_operation_read', { ...location, target: saved.target, operationId: pending.operationId })).state, 'unknown');
  const lookup = await w.call('operation_lookup_sek', { operationId: pending.operationId });
  assert.equal(lookup.code, 'UNKNOWN', JSON.stringify(lookup)); assert.equal(lookup.effect, 'unknown');
  assert.equal((await w.call('own_work_read', { ...location, target: saved.target })).document.properties.title, 'Fresh chosen course title');
  assert.deepEqual((await w.call('own_work_commit', request)).receipt, fresh.receipt);
  const events = (await readFile(join(w.root, w.course, '_system/logs/events.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(events.filter(row => row.operationId === pending.operationId).length, 0);
  assert.equal(events.filter(row => row.operationId === request.operationId).length, 1);
});

test('real process refuses course destinations outside the course, through links, or in reserved folders', async t => {
  const w = await courseWorkspace(t);
  const outside = join(w.parent, 'outside');
  await mkdir(outside);
  await symlink(outside, join(w.root, w.course, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  for (const location of [
    { course: '../outside' }, { course: 'Eget material' }, { course: 'kurser/Missing' },
    { course: w.course, folder: '../outside' }, { course: w.course, folder: '/outside' },
    ...['_system', 'method', 'manifesto', 'context', 'linked', 'saved/../../method'].map(folder => ({ course: w.course, folder })),
    { folder: 'saved' },
  ]) {
    const refused = await w.call('own_work_create', { ...location, operationId: randomUUID(), title: 'Refused fixture', text: 'Never published.\n' });
    assert.equal(refused.ok, false, JSON.stringify({ location, refused }));
    assert.equal(refused.effect, 'none');
    assert.equal(typeof refused.personTexts.sv, 'string');
    assert.equal(typeof refused.personTexts.en, 'string');
  }
  assert.deepEqual(await readdir(outside), []);
  assert.deepEqual(await readdir(join(w.root, 'Eget material')), []);
});

test('real process creates one learner-named course folder only on a save decision and retains its receipt', async t => {
  const w = await courseWorkspace(t);
  const tool = (await w.client.listTools()).tools.find(tool => tool.name === 'course_folder_create');
  assert.ok(tool, 'native course_folder_create is declared');
  assert.match(tool.description, /decided/);
  const request = { course: w.course, folder: 'saved', name: 'My fabricated theme', operationId: randomUUID() };
  const made = await w.call('course_folder_create', request);
  assert.equal(made.ok, true, JSON.stringify(made));
  assert.equal(made.folder, `${w.course}/saved/My fabricated theme`);
  assert.equal(made.receipt.course, w.course);
  assert.equal(made.receipt.name, request.name);
  assert.equal(made.personView.firstSentence, '/personTexts');
  assert.deepEqual(made.personView.textFields, ['/personTexts']);
  assert.equal(made.message, made.personTexts.sv);
  const eventLogs = await Promise.all(['_system/logs/events.jsonl', `${w.course}/_system/logs/events.jsonl`]
    .map(path => readFile(join(w.root, path), 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; })));
  const event = eventLogs.join('\n').split('\n').filter(Boolean).map(JSON.parse).find(row => row.eventRef === request.operationId);
  assert.equal(event?.kind, 'folder.create');
  assert.equal(event?.revision, null);
  const path = join(w.root, made.folder);
  assert.deepEqual(await readdir(path), []);
  const saved = await w.call('own_work_create', { course: w.course, folder: 'saved/My fabricated theme',
    operationId: randomUUID(), title: 'Theme note', text: 'Constructed theme text.\n' });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.deepEqual((await w.call('course_folder_create', request)).receipt, made.receipt);
  const clash = await w.call('course_folder_create', { ...request, operationId: randomUUID() });
  assert.equal(clash.ok, false); assert.equal(clash.effect, 'none');
  assert.deepEqual(await readdir(path), ['Theme note.md']);
  for (const change of [{ name: '../outside' }, { name: '_system' }, { folder: '', name: 'method' }, { name: '.hidden' }, { folder: 'method' }, { course: 'Eget material' }]) {
    const refused = await w.call('course_folder_create', { ...request, ...change, operationId: randomUUID() });
    assert.equal(refused.ok, false, JSON.stringify(refused));
    assert.equal(refused.effect, 'none');
    assert.equal(typeof refused.personTexts.en, 'string');
  }
  await w.client.close();
  const restarted = await w.connect();
  assert.deepEqual((await restarted.call('course_folder_create', request)).receipt, made.receipt);
  const lookup = await restarted.call('operation_lookup_sek', { operationId: request.operationId });
  assert.deepEqual(lookup.receipt, made.receipt);
  await rm(path, { recursive: true });
  const missing = await restarted.call('course_folder_create', request);
  assert.equal(missing.code, 'NOT_FOUND');
  assert.equal(missing.effect, 'none');
  assert.match(missing.personTexts.en, /folder/i);
  assert.match((await restarted.call('operation_lookup_sek', { operationId: request.operationId })).personTexts.en, /folder/i);
  assert.equal((await readdir(join(w.root, w.course, 'saved'))).includes(request.name), false, 'a retry never recreates a deleted folder');
});

test('every pending course folder reply supplies bilingual prose and a declared first sentence', async t => {
  const w = await courseWorkspace(t), request = { course: w.course, name: 'Uncertain folder fixture', operationId: randomUUID() };
  const made = await w.call('course_folder_create', request);
  const path = join(w.root, '_system/own-work/folders', `${request.operationId}.json`), record = JSON.parse(await readFile(path, 'utf8'));
  for (const identity of [record.identity, undefined]) {
    await writeFile(path, JSON.stringify({ ...record, state: 'prepared', identity }));
    const lookup = await w.call('operation_lookup_sek', { operationId: request.operationId });
    assert.equal(lookup.effect, 'unknown');
    assert.equal(lookup.personView.firstSentence, '/personTexts');
    if (!identity) {
      const reply = await w.call('course_folder_create', request);
      assert.equal(reply.state, 'unknown'); assert.equal(reply.effect, 'unknown');
      assert.equal(reply.personView.firstSentence, '/personTexts');
      assert.deepEqual(reply.personView.textFields, ['/personTexts']);
      assert.equal(reply.message, reply.personTexts.sv);
      for (const language of ['sv', 'en']) assert.match(reply.personTexts[language], language === 'sv' ? /mappen skapades/ : /folder was created/);
    }
  }
  assert.ok(made.receipt);
});

test('real process records course saves, changes and folders only in the course event log, with calls still in the study log', async t => {
  const w = await courseWorkspace(t), location = { course: w.course, folder: 'notes' };
  const created = { ...location, operationId: randomUUID(), title: 'Course log fixture', text: 'Text excluded from every log.\n' };
  const saved = await w.call('own_work_create', created);
  assert.equal(saved.ok, true, JSON.stringify(saved));
  const read = await w.call('own_work_read', { ...location, target: saved.target });
  const edit = { ...location, target: saved.target, operationId: randomUUID(), expectedRevision: saved.revision,
    changes: { blocks: [{ id: read.document.blocks[0].id, text: 'Revised text excluded from logs.\n' }] } };
  assert.equal((await w.call('own_work_commit', edit)).state, 'confirmed');
  const folder = { ...location, name: 'Log theme', operationId: randomUUID() };
  assert.equal((await w.call('course_folder_create', folder)).state, 'confirmed');
  const events = (await readFile(join(w.root, w.course, '_system/logs/events.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  for (const [operationId, kind] of [[created.operationId, 'create'], [edit.operationId, 'write'], [folder.operationId, 'folder.create']]) {
    const rows = events.filter(row => row.operationId === operationId);
    assert.equal(rows.length, 1, JSON.stringify({ operationId, events }));
    assert.equal(rows[0].kind, kind);
    assert.equal(rows[0].caller.route, 'client');
    assert.ok(rows[0].path.startsWith(w.course + '/'));
  }
  const study = await readFile(join(w.root, '_system/logs/events.jsonl'), 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
  for (const operationId of [created.operationId, edit.operationId, folder.operationId]) assert.equal(study.includes(operationId), false);
  const defaults = await w.call('own_work_create', { operationId: randomUUID(), title: 'Default log fixture', text: 'Default text excluded from logs.\n' });
  assert.ok((await readFile(join(w.root, '_system/logs/events.jsonl'), 'utf8')).includes(defaults.operationId));
  await w.client.close();
  const calls = await readFile(join(w.root, '_system/logs/calls.jsonl'), 'utf8');
  for (const name of ['own_work_read', 'own_work_create', 'own_work_commit', 'course_folder_create']) assert.ok(calls.includes(`"tool":"${name}"`));
  for (const path of ['_system/logs/calls.jsonl', '_system/logs/events.jsonl', `${w.course}/_system/logs/events.jsonl`]) {
    const log = await readFile(join(w.root, path), 'utf8');
    assert.equal(log.includes('excluded from'), false);
    assert.equal(log.includes('"changes"'), false);
  }
});

test('real process declares the course folder form and shows saved course work in the course tree', async t => {
  const w = await courseWorkspace(t);
  const describe = await w.describe();
  const action = describe.actions.find(action => action.name === 'course_folder_create');
  assert.ok(action, 'the person can choose the native folder action');
  const tool = (await w.client.listTools()).tools.find(tool => tool.name === action.tool);
  assert.deepEqual(action.inputSchema, tool.inputSchema);
  assert.deepEqual(action.inputSchema.required, ['course', 'name', 'operationId']);
  assert.ok(action.inputSchema.properties.course);
  assert.ok(action.inputSchema.properties.folder);
  assert.match(describe.dataLocationText.en, /course.*_system\/logs/);
  const request = { course: w.course, folder: 'notes', name: 'Tree fixture', operationId: randomUUID() };
  assert.equal((await w.call(action.tool, request)).ok, true);
  const saved = await w.call('own_work_create', { course: w.course, folder: 'notes/Tree fixture', operationId: randomUUID(),
    title: 'Visible fabricated note', text: 'Constructed visible course text.\n' });
  const tree = await w.call('workspace_tree_sek', { scope: 'scope:workspace', under: workspaceReadRef(saved.folder), depth: 4 });
  assert.equal(tree.ok, true, JSON.stringify(tree));
  const entry = tree.entries.find(entry => entry.path === `${saved.folder}/${saved.name}`);
  assert.ok(entry, 'the course tree contains the saved work');
  assert.equal(entry.kind, 'file');
  assert.equal(entry.ref, saved.receipt.ref);
  const file = await w.call('file_read_sek', { ref: entry.ref });
  assert.equal(file.ok, true);
});

test('a course list names its one-folder scope and explains how to find work in other folders', async t => {
  const w = await courseWorkspace(t);
  assert.equal((await w.call('course_folder_create', { course: w.course, name: 'essä', operationId: randomUUID() })).state, 'confirmed');
  const saved = await w.call('own_work_create', { course: w.course, folder: 'essä', operationId: randomUUID(), title: 'Nested essay fixture', text: 'Constructed nested course text.\n' });
  const listed = await w.call('own_work_list', { course: w.course, workspaceId: w.workspaceId });
  assert.deepEqual(listed.documents, []);
  for (const language of ['sv', 'en']) {
    assert.ok(listed.personTexts[language].includes(w.course));
    assert.match(listed.personTexts[language], language === 'sv' ? /undermappar.*AI:n.*mappar och filer/s : /subfolders.*AI.*folders and files/s);
  }
  assert.equal(listed.personView.firstSentence, '/personTexts');
  const declaration = (await w.client.listTools()).tools.find(tool => tool.name === 'own_work_list');
  assert.match(declaration.description, /one folder.*workspace_tree_sek/s);
  const tree = await w.call('workspace_tree_sek', { under: workspaceReadRef(w.course), depth: 3 });
  assert.ok(tree.entries.some(entry => entry.ref === saved.receipt.ref));
  assert.equal((await w.call('own_work_list', { course: w.course, folder: 'essä', workspaceId: w.workspaceId })).documents.length, 1);
});

test('renamed courses and moved texts have actionable bilingual explanations', async t => {
  const w = await courseWorkspace(t), location = { course: w.course, folder: 'saved' };
  const saved = await w.call('own_work_create', { ...location, operationId: randomUUID(), title: 'Moved text fixture', text: 'Constructed movable text.\n' });
  await rename(join(w.root, saved.folder, saved.name), join(w.root, w.course, 'notes', saved.name));
  const missing = await w.call('own_work_read', { ...location, target: saved.target });
  assert.equal(missing.code, 'NOT_FOUND'); assert.equal(missing.effect, 'none');
  assert.match(missing.personTexts.sv, /flyttats|flyttad/); assert.match(missing.personTexts.en, /moved/);
  assert.equal((await w.call('own_work_read', { course: w.course, folder: 'notes', target: saved.target })).ok, true);
  const course = 'kurser/Renamed fabricated course';
  await retryFilesystem(() => rename(join(w.root, w.course), join(w.root, course)));
  const refused = await w.call('own_work_list', { course, workspaceId: w.workspaceId });
  assert.equal(refused.code, 'COURSE_RENAMED'); assert.equal(refused.effect, 'none');
  assert.match(refused.personTexts.sv, /återställ|Återställ/); assert.match(refused.personTexts.en, /Restore|restore/);
  assert.equal(refused.personView.firstSentence, '/personTexts');
  assert.deepEqual(refused.personTexts, (await w.describe()).personTexts.codes.COURSE_RENAMED);
  const file = workspaceReadRef(`${course}/notes/${saved.name}`);
  for (const [tool, args] of [
    ['workspace_tree_sek', { under: workspaceReadRef(course) }], ['file_read_sek', { ref: file }],
    ['own_work_create', { course, folder: 'notes', operationId: randomUUID(), title: 'Never saved after rename', text: 'Constructed refused text.\n' }],
  ]) {
    const reply = await w.call(tool, args);
    assert.equal(reply.ok, false, JSON.stringify(reply)); assert.equal(reply.code, 'COURSE_RENAMED', JSON.stringify(reply));
    assert.equal(reply.effect, 'none'); assert.deepEqual(reply.personTexts, refused.personTexts);
    assert.equal(reply.personView.firstSentence, '/personTexts'); assert.equal(reply.content, undefined);
  }
  for (const name of ['Visible sibling A', 'Visible sibling B']) await mkdir(join(w.root, 'kurser', name));
  const args = { under: workspaceReadRef('kurser'), depth: 1 };
  const listed = await w.call('workspace_tree_sek', args);
  assert.equal(listed.ok, true, JSON.stringify(listed)); assert.equal(listed.withheld, 1);
  assert.equal(listed.withheldReason.code, 'COURSE_RENAMED'); assert.equal(listed.withheldReason.effect, 'none');
  assert.deepEqual(listed.withheldReason.personTexts, refused.personTexts);
  assert.equal(listed.personView.firstSentence, '/withheldReason/personTexts');
  assert.deepEqual(listed.entries.map(row => row.name), ['Visible sibling A', 'Visible sibling B']);
  assert.equal(JSON.stringify(listed).includes(course), false, 'The withheld course has no public name or ref');
  const first = await w.call('workspace_tree_sek', { ...args, limit: 1 });
  assert.ok(first.nextCursor); assert.equal(first.withheld, 0); assert.equal(first.withheldReason, undefined);
  const last = await w.call('workspace_tree_sek', { ...args, limit: 1, cursor: first.nextCursor });
  assert.equal(last.nextCursor, null); assert.equal(last.withheld, 1);
  assert.deepEqual(last.withheldReason, listed.withheldReason);
  await retryFilesystem(() => rename(join(w.root, course), join(w.root, w.course)));
  assert.equal((await w.call('own_work_list', { ...location, workspaceId: w.workspaceId })).ok, true);
});

test('temporary-shaped course folder names are refused without disrupting later saves', async t => {
  const w = await courseWorkspace(t), name = `${randomUUID()}.json.pending-${randomUUID()}`;
  const refused = await w.call('course_folder_create', { course: w.course, name, operationId: randomUUID() });
  assert.equal(refused.code, 'COURSE_FOLDER_NAME_INVALID', JSON.stringify(refused));
  assert.equal(refused.effect, 'none');
  for (const language of ['sv', 'en']) assert.match(refused.personTexts[language], language === 'sv' ? /tillfällig/ : /temporary/);
  await mkdir(join(w.root, w.course, name));
  const selected = await w.call('own_work_create', { course: w.course, folder: name, operationId: randomUUID(), title: 'Refused destination', text: 'Never published.\n' });
  assert.equal(selected.code, 'COURSE_FOLDER_NAME_INVALID', JSON.stringify(selected));
  assert.deepEqual(selected.personTexts, refused.personTexts);
  for (const title of ['First unaffected save', 'Second unaffected save']) {
    assert.equal((await w.call('own_work_create', { course: w.course, folder: 'saved', operationId: randomUUID(), title, text: 'Constructed retained text.\n' })).state, 'confirmed');
  }
});

test('real process refuses a new folder beyond the admitted depth before making a record or folder', async t => {
  const w = await courseWorkspace(t), folder = Array(8).fill('level').join('/');
  await mkdir(join(w.root, w.course, folder), { recursive: true });
  const operationId = randomUUID();
  const reply = await w.call('course_folder_create', { course: w.course, folder, name: 'Too deep', operationId });
  assert.equal(reply.ok, false, JSON.stringify(reply));
  assert.equal(reply.effect, 'none');
  assert.deepEqual(await readdir(join(w.root, w.course, folder)), []);
  await assert.rejects(readFile(join(w.root, '_system/own-work/folders', `${operationId}.json`)), { code: 'ENOENT' });
});

test('real process refuses filesystem aliases of reserved folders and non-canonical folder case', async t => {
  const w = await courseWorkspace(t, 'Fabricated earlier course', true);
  const before = await readdir(join(w.root, w.course, 'manifest'));
  for (const folder of ['manifeſt', 'manifeﬅ', 'manifeﬆ', 'SPARAT', 'ANTECKNINGAR']) {
    const reply = await w.call('own_work_create', { course: w.course, folder, operationId: randomUUID(),
      title: 'Alias refusal fixture', text: 'Never published through an alias.\n' });
    assert.equal(reply.ok, false, JSON.stringify({ folder, reply }));
    assert.equal(reply.effect, 'none');
  }
  assert.deepEqual(await readdir(join(w.root, w.course, 'manifest')), before);
  const saved = await w.call('own_work_create', { course: w.course, folder: 'sparat', operationId: randomUUID(),
    title: 'Canonical fixture', text: 'Constructed canonical course text.\n' });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal((await w.call('file_read_sek', { ref: saved.receipt.ref })).ok, true);
});

test('real process saves in a course whose name init_course admits with a joined emoji', async t => {
  const w = await courseWorkspace(t, 'Fabricated study 👩‍🔬');
  const folder = await w.call('course_folder_create', { course: w.course, folder: 'saved', name: 'My theme', operationId: randomUUID() });
  assert.equal(folder.ok, true, JSON.stringify(folder));
  const lookedUp = await w.call('operation_lookup_sek', { operationId: folder.receipt.operationId });
  assert.deepEqual(lookedUp.receipt, folder.receipt);
  const saved = await w.call('own_work_create', { course: w.course, folder: 'saved/My theme', operationId: randomUUID(),
    title: 'Joined course fixture', text: 'Constructed course name fixture.\n' });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal(saved.receipt.course, w.course);
  assert.equal((await w.call('file_read_sek', { ref: saved.receipt.ref })).ok, true);
});

test('real process explains invalid folder names and permits a learner folder named Metod inside sparat', async t => {
  const w = await courseWorkspace(t, 'Fabricated earlier course', true);
  const invalid = await w.call('course_folder_create', { course: w.course, folder: 'sparat', name: 'Wrong:name', operationId: randomUUID() });
  assert.equal(invalid.ok, false); assert.equal(invalid.effect, 'none');
  assert.match(invalid.personTexts.sv, /mappnamn.*:/);
  assert.match(invalid.personTexts.en, /folder name.*:/);
  const reserved = await lstat(join(w.root, w.course, 'manifest'), { bigint: true });
  const aliased = await lstat(join(w.root, w.course, 'manifeſt'), { bigint: true })
    .catch(error => { if (error.code === 'ENOENT') return undefined; throw error; });
  const alias = await w.call('course_folder_create', { course: w.course, name: 'manifeſt', operationId: randomUUID() });
  if (aliased?.dev === reserved.dev && aliased?.ino === reserved.ino) {
    assert.equal(alias.ok, false); assert.equal(alias.effect, 'none');
  } else assert.equal(alias.ok, true, 'a distinct real name is allowed on a case-sensitive file system');
  const made = await w.call('course_folder_create', { course: w.course, folder: 'sparat', name: 'Metod', operationId: randomUUID() });
  assert.equal(made.ok, true, JSON.stringify(made));
  const saved = await w.call('own_work_create', { course: w.course, folder: 'sparat/Metod', operationId: randomUUID(),
    title: 'Nested method-name fixture', text: 'Constructed learner folder text.\n' });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal((await w.call('file_read_sek', { ref: saved.receipt.ref })).ok, true);
  assert.equal((await w.call('operation_lookup_sek', { operationId: made.receipt.operationId })).ok, true);
  assert.equal((await w.call('own_work_create', { course: w.course, folder: 'metod', operationId: randomUUID(),
    title: 'Never saved', text: 'Reserved top level.\n' })).ok, false);
});

test('real process admits a learner-owned mallar folder inside a course and retains actual reserved directories', async t => {
  const w = await courseWorkspace(t, 'Fabricated earlier course', true);
  const made = await w.call('course_folder_create', { course: w.course, name: 'mallar', operationId: randomUUID() });
  assert.equal(made.ok, true, JSON.stringify(made));
  assert.equal((await w.call('operation_lookup_sek', { operationId: made.receipt.operationId })).ok, true);
  const saved = await w.call('own_work_create', { course: w.course, folder: 'mallar', operationId: randomUUID(),
    title: 'Learner-owned folder fixture', text: 'Constructed learner folder text.\n' });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal((await w.call('file_read_sek', { ref: saved.receipt.ref })).ok, true);
  for (const name of ['metod', 'kontext', 'manifest']) {
    const refused = await w.call('course_folder_create', { course: w.course, name, operationId: randomUUID() });
    assert.equal(refused.ok, false); assert.equal(refused.effect, 'none');
  }
  const aliased = await lstat(join(w.root, w.course, 'Manifest'), { bigint: true })
    .catch(error => { if (error.code === 'ENOENT') return undefined; throw error; });
  const differentlyCased = await w.call('course_folder_create', { course: w.course, name: 'Manifest', operationId: randomUUID() });
  assert.equal(differentlyCased.ok, false, 'native creation keeps case-insensitive names for portability');
  assert.equal(differentlyCased.effect, 'none');
  if (!aliased) {
    await mkdir(join(w.root, w.course, 'Manifest'));
    assert.equal((await w.call('own_work_create', { course: w.course, folder: 'Manifest', operationId: randomUUID(),
      title: 'Distinct spelling fixture', text: 'Constructed distinct folder text.\n' })).ok, true);
  }
});


test('a signed negative course folder inode reads back, replays and permits later folder creation while zero stays invalid', async t => {
  const w = await courseWorkspace(t), location = { course: w.course, folder: 'saved' };
  const request = { ...location, name: 'Fabricated signed inode folder', operationId: randomUUID() };
  const observer = join(w.parent, 'signed-inode-observer.mjs');
  await writeFile(observer, `import fs from 'node:fs/promises'; import { syncBuiltinESMExports } from 'node:module';
import { samePath } from ${JSON.stringify(new URL('../dist/platform.js', import.meta.url).href)};
const lstat = fs.lstat;
fs.lstat = async (path, options) => {
  const stat = await lstat(path, options);
  if (options?.bigint && samePath(String(path), process.env.SEK_SIGNED_INODE_PATH)) stat.ino = -0x7fff_ffff_ffff_ffffn;
  return stat;
}; syncBuiltinESMExports();`);
  const peer = await w.connect({ observer, env: { SEK_SIGNED_INODE_PATH: join(w.root, w.course, 'saved', request.name) } });
  const made = await peer.call('course_folder_create', request);
  assert.equal(made.state, 'confirmed', JSON.stringify(made));
  const path = join(w.root, '_system/own-work/folders', `${request.operationId}.json`), bytes = await readFile(path), record = JSON.parse(bytes);
  assert.ok(BigInt(record.identity.ino) < 0n, 'The real folder record must retain the signed bigint identity');
  const lookup = await peer.call('operation_lookup_sek', { operationId: request.operationId });
  assert.equal(lookup.state, 'confirmed', JSON.stringify(lookup)); assert.deepEqual(lookup.receipt, made.receipt);
  assert.deepEqual((await peer.call('course_folder_create', request)).receipt, made.receipt);
  const later = { ...location, name: 'Fabricated later inode folder', operationId: randomUUID() };
  assert.equal((await peer.call('course_folder_create', later)).state, 'confirmed');
  for (const ino of ['0', '-0']) {
    try {
      await writeFile(path, JSON.stringify({ ...record, identity: { ...record.identity, ino } }));
      const invalid = await peer.call('operation_lookup_sek', { operationId: request.operationId });
      assert.equal(invalid.code, 'UNREADABLE_OPERATION', JSON.stringify(invalid)); assert.equal(invalid.effect, 'unknown');
    } finally { await writeFile(path, bytes); }
  }
  assert.deepEqual((await peer.call('operation_lookup_sek', { operationId: request.operationId })).receipt, made.receipt);
  assert.deepEqual((await readdir(join(w.root, w.course, 'saved'))).sort(), ['intentions', request.name, later.name].sort());
});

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
