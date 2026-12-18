import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { logFixture } from './log-fixture.mjs';
import { initConfig } from '../dist/init-workspace.js';
import { initWorkspace } from '../vendor/init-basis/basis.mjs';
import { NotesStore } from '../dist/notes-store.js';
import { workspaceReadRef } from '../dist/workspace-read.js';
import { hashBytes } from '../dist/own-work-document.js';
import { snapshot } from './helpers.mjs';
import { requestNotices, requestLabels, requestRefusals, boxDescriptionAddition } from '../dist/notes-texts.js';
import { loggedTools } from '../dist/workspace-logs.js';
import { documentWritingTools } from '../dist/usage-log.js';
import { observeUsageEdits } from '../dist/usage-observation.js';
import { driveUnsupported } from '../dist/person-texts.js';

const readers = ['ai_requests_read_sek', 'memos_read_sek'];
const dispositions = ['ai_request_done_sek', 'ai_request_drop_sek'];
const additions = ['ai_request_add_sek', 'ai_request_add_workspace_sek'];
const all = [...readers, ...dispositions, ...additions, 'memo_add_sek', 'next_step_sek'];
const requestRead = { scopeRef: 'scope:workspace', componentId: 'ai-requests' };
const memoRead = { scopeRef: 'scope:workspace', componentId: 'memos' };
async function connected(t, options = {}) {
  const f = await logFixture(t, { mode: 'box', route: 'client', ...options });
  if (f.init.config.mode === 'box') {
    await mkdir(f.root);
    const made = await initWorkspace(await initConfig(process.cwd(), undefined, 'fixture', {
      mode: 'box', boxRoot: f.root, stateDir: f.init.config.stateDir,
    }));
    assert.equal(made.ok, true);
    await f.check.bind(f.root, made.workspace.ref);
  } else assert.equal((await f.initialise()).ok, true);
  const workspaceRef = (await f.check.check()).ref;
  const store = new NotesStore({ root: f.root, workspaceRef, language: 'en',
    caller: { route: 'shell', client: 'fabricated-shell' }, verifyWorkspace: async () => {} });
  const add = async (text, target = { kind: 'workspace', workspaceRef }) => store.add({
    workspaceRef, operationId: randomUUID(), text, target,
  });
  return { ...f, workspaceRef, store, add };
}
const changeArgs = (f, saved) => ({ workspaceRef: f.workspaceRef, ref: workspaceReadRef(saved.path),
  expectedRevision: saved.revision, operationId: randomUUID() });
const body = bytes => bytes.subarray(bytes.indexOf('\n---\n') + 5);

test('local historical lookup keeps its pre-setup refusal', async t => {
  const f = await logFixture(t);
  const reply = await f.call('operation_lookup_sek', { operationId: randomUUID() });
  assert.equal(reply.code, 'PS_NOT_READY');
  assert.equal(reply.effect, 'none');
});

test('notes retain unsupported-drive refusals without changing request or memo files', async t => {
  const f = await connected(t), saved = await f.add('Fabricated retained request');
  const before = await snapshot(f.root);
  f.check.check = async () => ({ binding: 'unbound', code: 'DRIVE_UNSUPPORTED', message: driveUnsupported.sv });
  for (const [name, args] of [['next_step_sek', {}], ['ai_requests_read_sek', requestRead], ['memos_read_sek', memoRead],
    ...dispositions.map(name => [name, changeArgs(f, saved)])]) {
    const reply = await f.call(name, args);
    assert.equal(reply.code, 'DRIVE_UNSUPPORTED', name);
    assert.equal(reply.effect, 'none');
    assert.deepEqual(reply.personTexts, driveUnsupported);
  }
  const lookup = await f.call('operation_lookup_sek', { operationId: randomUUID() });
  assert.equal(lookup.code, 'UNKNOWN');
  assert.equal(lookup.effect, 'unknown');
  assert.equal(lookup.reason.code, 'DRIVE_UNSUPPORTED');
  assert.deepEqual(await snapshot(f.root), before);
});

test('notes route table agrees with inventory and direct-call refusals', async t => {
  for (const mode of ['local', 'box']) for (const route of ['client', 'shell'])
    for (const connectionMode of ['local-stdio', 'bridged']) for (const serviceMode of ['ordinary', 'developer']) {
      const f = await logFixture(t, { mode, route, connectionMode, serviceMode });
      const shell = mode === 'box' && route === 'shell';
      const client = route === 'client' && (mode === 'box' || connectionMode === 'local-stdio');
      const offered = new Set(shell ? [...additions, ...readers, 'memo_add_sek', 'ai_request_drop_sek']
        : client ? [...readers, ...dispositions, 'next_step_sek', ...(mode === 'local' ? ['memo_add_sek'] : [])] : []);
      const inventory = (await f.sdk.listTools()).tools;
      for (const name of all) {
        const tool = inventory.find(tool => tool.name === name);
        assert.equal(!!tool, offered.has(name), `${mode}/${route}/${connectionMode}/${serviceMode}: ${name}`);
        if (tool) assert.equal(tool.inputSchema.additionalProperties, false);
        else assert.equal((await f.sdk.callTool({ name, arguments: {} })).isError, true);
      }
      if (mode === 'box') for (const name of ['own_work_create', 'own_work_commit', 'material_add_sek', 'init_course', 'init_workspace_sek'])
        assert.equal(inventory.some(tool => tool.name === name), false, name);
    }
  const reader = await logFixture(t, { route: 'shell', readOnly: true });
  for (const name of all) assert.equal((await reader.sdk.callTool({ name, arguments: {} })).isError, true);
});

test('box clients read the box-bound folder without hand-off or memo-add actions', async t => {
  const f = await connected(t);
  const saved = await f.add('  Fabricated box request\r\n😀');
  await f.store.addMemo({ workspaceRef: f.workspaceRef, operationId: randomUUID(), text: 'Fabricated box memo' });
  const requests = await f.call('ai_requests_read_sek', requestRead);
  assert.equal(requests.content[0].path, saved.path);
  assert.equal(requests.actions.some(action => additions.includes(action.tool)), false);
  const memos = await f.call('memos_read_sek', memoRead);
  assert.equal(memos.content[0].text, 'Fabricated box memo');
  assert.equal(memos.actions.some(action => action.tool === 'memo_add_sek'), false);
  const file = await f.call('file_read_sek', { ref: workspaceReadRef(saved.path) });
  assert.equal(file.personView?.document?.handOff, undefined);
  const description = await f.call('describe_workspace_sek');
  assert.equal(description.readOnly, false);
  assert.equal(description.description.en.includes(boxDescriptionAddition.en), false);
  assert.equal(f.sdk.getInstructions().includes(boxDescriptionAddition.en), false);
  assert.equal(description.scopes.some(scope => scope.handOff), false);
  assert.equal(description.components.some(component => component.id === 'ai-requests'), true);
});

test('a request page keeps its read workspace in actions when the connection changes afterwards', { concurrency: false }, async t => {
  const f = await connected(t), saved = await f.add('Fabricated first folder');
  const other = join(f.allowed, 'Other box');
  await mkdir(other);
  const made = await initWorkspace(await initConfig(process.cwd(), undefined, 'fixture', {
    mode: 'box', boxRoot: other, stateDir: f.init.config.stateDir,
  }));
  assert.equal(made.ok, true);
  const original = NotesStore.prototype.list;
  NotesStore.prototype.list = async function(input) {
    const page = await original.call(this, input);
    await f.check.bind(other, made.workspace.ref, true);
    return page;
  };
  try {
    const page = await f.call('ai_requests_read_sek', requestRead);
    assert.equal(page.ok, true);
    assert.equal(page.content[0].path, saved.path);
    assert.ok(page.content[0].actions.every(action => action.args.workspaceRef === f.workspaceRef));
  } finally { NotesStore.prototype.list = original; }
});

test('next step reads exact oldest open requests, target evidence and ranges without changing files', async t => {
  const f = await connected(t);
  await writeFile(join(f.root, 'subject.txt'), 'Fabricated original');
  const target = { kind: 'file', path: 'subject.txt', revision: hashBytes('Fabricated original'), range: { offset: 2, length: 5 } };
  const a = await f.add('Already done'), b = await f.add('  Exact words\r\n\ufeff😀  ', target), c = await f.add('Whole folder');
  await f.store.change({ workspaceRef: f.workspaceRef, operationId: randomUUID(), ref: a.path, expectedRevision: a.revision, state: 'done' });
  const before = await snapshot(f.root);
  const first = await f.call('next_step_sek', { limit: 1 });
  assert.equal(first.ok, true);
  assert.equal(first.content[0].path, b.path);
  assert.equal(first.content[0].text, '  Exact words\r\n\ufeff😀  ');
  assert.deepEqual(first.content[0].target, target);
  assert.equal(first.content[0].targetStatus.state, 'current');
  assert.equal(first.content[0].targetStatus.revision, target.revision);
  const continuation = first.actions.find(action => action.tool === 'next_step_sek' && action.args.cursor);
  assert.deepEqual(continuation.args, { limit: 1, cursor: first.nextCursor });
  const second = await f.call(continuation.tool, continuation.args);
  assert.equal(second.content[0].path, c.path);
  assert.equal(second.nextCursor, null);
  assert.deepEqual(await snapshot(f.root), before);
  await writeFile(join(f.root, 'subject.txt'), 'Fabricated changed');
  const changed = await f.call('next_step_sek');
  assert.deepEqual(changed.content[0].targetStatus.personTexts, requestNotices.targetChanged);
  assert.equal(changed.content[0].targetStatus.state, 'changed');
  assert.deepEqual(changed.content[0].target, target);
  await rm(join(f.root, 'subject.txt'));
  const missing = await f.call('next_step_sek');
  assert.equal(missing.content[0].targetStatus.state, 'missing');
  assert.deepEqual(missing.content[0].targetStatus.personTexts, requestNotices.targetMissing);
  assert.deepEqual(body(await readFile(join(f.root, b.path))), Buffer.from('  Exact words\r\n\ufeff😀  '));
});

test('partial next-step coverage never claims that no open requests exist', async t => {
  const f = await connected(t), saved = await f.add('Fabricated words');
  await writeFile(join(f.root, saved.path), 'damaged');
  const before = await snapshot(f.root), page = await f.call('next_step_sek');
  assert.equal(page.ok, true);
  assert.equal(page.coverage.complete, false);
  assert.equal(page.coverage.invalid, 1);
  assert.deepEqual(page.content, []);
  assert.ok(page.notices.some(text => text.en.includes('incomplete')));
  assert.ok(!page.notices.some(text => text.en === requestNotices.noOpen.en));
  assert.deepEqual(await snapshot(f.root), before);
});

test('dispositions bind the request file revision and refuse target refs and stale revisions', async t => {
  const f = await connected(t);
  await writeFile(join(f.root, 'subject.txt'), 'Fabricated subject');
  const saved = await f.add('Fabricated words');
  for (const extra of [{ ref: workspaceReadRef('subject.txt') }, { expectedRevision: '0'.repeat(64) }, { workspaceRef: f.workspaceRef + '-stale' }]) {
    const before = await readFile(join(f.root, saved.path));
    const reply = await f.call('ai_request_done_sek', { ...changeArgs(f, saved), ...extra });
    assert.equal(reply.effect, 'none');
    assert.equal(reply.ok, false);
    assert.deepEqual(await readFile(join(f.root, saved.path)), before);
  }
  const attempts = dispositions.map(tool => ({ tool, args: changeArgs(f, saved) }));
  const outcomes = await Promise.all(attempts.map(({ tool, args }) => f.call(tool, args)));
  assert.equal(outcomes.filter(reply => reply.effect === 'confirmed').length, 1);
  const losing = outcomes.findIndex(reply => reply.effect !== 'confirmed');
  const refused = outcomes[losing].code === 'WRITER_BUSY'
    ? await f.call(attempts[losing].tool, attempts[losing].args) : outcomes[losing];
  assert.equal(refused.code, 'REVISION_CONFLICT');
  assert.equal(await readFile(join(f.root, 'subject.txt'), 'utf8'), 'Fabricated subject');
});

test('lookup during an admitted disposition reports UNKNOWN before a record exists', { concurrency: false }, async t => {
  const f = await connected(t), saved = await f.add('Fabricated held disposition');
  const args = changeArgs(f, saved), original = NotesStore.prototype.change;
  let release, entered;
  const held = new Promise(resolve => { release = resolve; }), started = new Promise(resolve => { entered = resolve; });
  NotesStore.prototype.change = async function(input) { entered(); await held; return original.call(this, input); };
  const writing = f.call('ai_request_done_sek', args);
  try {
    await started;
    const lookup = await f.call('operation_lookup_sek', { operationId: args.operationId });
    assert.equal(lookup.code, 'UNKNOWN');
    assert.equal(lookup.effect, 'unknown');
  } finally { release(); NotesStore.prototype.change = original; await writing; }
});

for (const tool of dispositions) test(`${tool} changes only request state with replay, retained lookup and revision conflicts`, async t => {
  const f = await connected(t), words = '\ufeff  Fabricated\r\n---\n😀  ';
  const saved = await f.add(words), original = await readFile(join(f.root, saved.path));
  const args = changeArgs(f, saved), reply = await f.call(tool, args);
  assert.equal(reply.effect, 'confirmed', JSON.stringify(reply));
  assert.deepEqual(reply.personTexts, tool.includes('done') ? requestNotices.done : requestNotices.dropped);
  const updated = await readFile(join(f.root, saved.path));
  assert.deepEqual(body(updated), body(original));
  assert.deepEqual(JSON.parse(updated.toString().split('\n')[1]).target, JSON.parse(original.toString().split('\n')[1]).target);
  assert.deepEqual((await f.call(tool, args)).outcome, reply.outcome);
  assert.deepEqual((await f.call('operation_lookup_sek', { operationId: args.operationId })).outcome, reply.outcome);
  const events = (await readFile(join(f.root, '_system/logs/events.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(events.filter(event => event.operationId === args.operationId).length, 1);
  assert.equal(events.find(event => event.operationId === args.operationId).route, tool);
  const conflict = await f.call(tool, { ...args, expectedRevision: reply.revision });
  assert.equal(conflict.code, 'OPERATION_CONFLICT');
  const closed = await f.call(tool, { ...args, operationId: randomUUID(), expectedRevision: reply.revision });
  assert.equal(closed.code, 'REQUEST_CLOSED');
  assert.deepEqual(closed.personTexts, requestRefusals.stateChanged);
  assert.equal((await f.call('ai_requests_read_sek', requestRead)).content.length, 1);
  const empty = await f.call('next_step_sek');
  assert.deepEqual(empty.notices, [requestNotices.noOpen]);
});

test('box shell offers a fully bound drop question on open rows and saved file views, never done', async t => {
  const f = await connected(t, { route: 'shell' }), saved = await f.add('Fabricated drop');
  const page = await f.call('ai_requests_read_sek', requestRead);
  const row = page.content[0], file = await f.call('file_read_sek', { ref: row.ref });
  for (const read of [row, file]) {
    const action = read.actions.find(action => action.tool === 'ai_request_drop_sek');
    assert.deepEqual(action.confirm, { question: requestNotices.dropQuestion, yes: requestLabels.drop, no: requestNotices.keepOpen });
    assert.deepEqual(action.args, { workspaceRef: f.workspaceRef, ref: workspaceReadRef(saved.path), expectedRevision: saved.revision });
    assert.equal(action.operationIdField, 'operationId');
    assert.equal(action.revisionArg, 'expectedRevision');
    assert.deepEqual(Object.keys(action.inputSchema.properties).sort(), ['expectedRevision', 'operationId', 'ref', 'workspaceRef']);
    assert.equal(read.actions.some(action => action.tool === 'ai_request_done_sek'), false);
  }
  const dropped = await f.call('ai_request_drop_sek', changeArgs(f, saved));
  assert.equal(dropped.effect, 'confirmed');
  const closed = await f.call('file_read_sek', { ref: row.ref });
  assert.equal(closed.actions?.some(action => action.tool === 'ai_request_drop_sek') ?? false, false);
  assert.deepEqual(body(await readFile(join(f.root, saved.path))), Buffer.from('Fabricated drop'));
});

test('local client notes use its connected folder, retain ordinary lookup and classify publications once', async t => {
  const f = await connected(t, { mode: 'local' });
  const memo = { workspaceRef: f.workspaceRef, operationId: randomUUID(), text: '  Local memo\r\n' };
  const edits = [];
  const saved = await observeUsageEdits(edits, () => f.call('memo_add_sek', memo));
  assert.equal(saved.effect, 'confirmed');
  assert.deepEqual(edits, [{ act: 'added', documentKind: 'unknown' }]);
  assert.deepEqual((await f.call('operation_lookup_sek', { operationId: memo.operationId })).outcome, saved.outcome);
  assert.equal((await f.call('memos_read_sek', memoRead)).content[0].text, memo.text);
  await observeUsageEdits(edits, () => f.call('memo_add_sek', memo));
  assert.equal(edits.length, 1);
  const request = await f.add('Local request');
  const done = await observeUsageEdits(edits, () => f.call('ai_request_done_sek', changeArgs(f, request)));
  assert.equal(done.effect, 'confirmed');
  assert.deepEqual(edits[1], { act: 'changed', documentKind: 'unknown' });
  for (const name of [...readers, ...dispositions, 'next_step_sek', 'memo_add_sek']) assert.ok(loggedTools.includes(name));
  for (const name of [...dispositions, 'memo_add_sek']) assert.ok(documentWritingTools.includes(name));
  const imported = await f.call('material_add_sek', { operationId: randomUUID(), under: workspaceReadRef(f.init.config.layout.inbox), name: 'fabricated.txt', content: 'Fabricated material', encoding: 'utf-8' });
  assert.equal(imported.ok, true, JSON.stringify(imported));
  const lookup = await f.call('operation_lookup_sek', { operationId: imported.receipt.operationId });
  assert.equal(lookup.receipt.operationId, imported.receipt.operationId);
  const creation = await f.call('own_work_create', { operationId: randomUUID(), title: 'Fabricated ordinary save', text: 'Fabricated saved text' });
  assert.equal(creation.state, 'confirmed');
  const ordinaryLookup = await f.call('operation_lookup_sek', { operationId: creation.operationId });
  assert.equal(ordinaryLookup.state, 'confirmed');
});

test('missing recorded local folder refuses every new offered operation without writing', async t => {
  const f = await connected(t, { mode: 'local' });
  const saved = await f.add('Fabricated retained request');
  await rm(f.root, { recursive: true });
  for (const [name, args] of [['next_step_sek', {}], ['ai_requests_read_sek', requestRead], ['memos_read_sek', memoRead],
    ['memo_add_sek', { workspaceRef: f.workspaceRef, operationId: randomUUID(), text: 'Fabricated memo' }],
    ...dispositions.map(name => [name, changeArgs(f, saved)])]) {
    const refused = await f.call(name, args);
    assert.equal(refused.code, 'NOT_INITIALISED', name);
    assert.equal(refused.effect, 'none');
  }
  await assert.rejects(readFile(join(f.root, '_system/notes/config.json')), { code: 'ENOENT' });
});
