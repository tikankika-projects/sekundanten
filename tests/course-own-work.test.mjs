import { testTime } from './time.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { copyFile, lstat, mkdir, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { test } from 'node:test';
import { OwnWorkStore } from '../dist/own-work-store.js';
import { workspaceReadRef } from '../dist/workspace-read.js';
import { retryFilesystem } from '../dist/platform.js';
import { snapshotWithoutCallLog } from './helpers.mjs';
import { courseWorkspace } from './course-own-work-fixture.mjs';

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
  assert.deepEqual(listed.entries.map(row => row.name), ['Visible sibling A', 'Visible sibling B', 'Övningskurs (påhittad)']);
  assert.equal(JSON.stringify(listed).includes(course), false, 'The withheld course has no public name or ref');
  const first = await w.call('workspace_tree_sek', { ...args, limit: 1 });
  assert.ok(first.nextCursor); assert.equal(first.withheld, 0); assert.equal(first.withheldReason, undefined);
  const middle = await w.call('workspace_tree_sek', { ...args, limit: 1, cursor: first.nextCursor });
  assert.ok(middle.nextCursor); assert.equal(middle.withheld, 0); assert.equal(middle.withheldReason, undefined);
  const last = await w.call('workspace_tree_sek', { ...args, limit: 1, cursor: middle.nextCursor });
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
