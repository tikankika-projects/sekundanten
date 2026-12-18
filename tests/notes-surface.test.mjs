import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, truncate, rm, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { logFixture } from './log-fixture.mjs';
import { initConfig } from '../dist/init-workspace.js';
import { initWorkspace } from '../vendor/init-basis/basis.mjs';
import { workspaceReadRef } from '../dist/workspace-read.js';
import { personViewSchema } from '../dist/person-view.js';
import { documentHandOffEvidence, scopeHandOffEvidence, propertyFormRetirementEvidence } from './contract-processes/amendment045.mjs';
import { topBarEvidence, componentReadBindingEvidence } from './contract-processes/amendment021.mjs';
import { snapshot } from './helpers.mjs';
import { boxDescriptionAddition, boxStorage } from '../dist/notes-texts.js';
import { NotesStore } from '../dist/notes-store.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { cleanupAfterTest, credentialEnvironment, serviceEnvironment } from './helpers.mjs';
import { retainedNovaReader } from './nova-reader-fixture.mjs';

const tools = ['ai_request_add_sek', 'ai_request_add_workspace_sek', 'memo_add_sek', 'ai_requests_read_sek', 'memos_read_sek'];
async function box(t, options = {}) {
  const f = await logFixture(t, { mode: 'box', route: 'shell', ...options });
  await mkdir(f.root);
  const made = await initWorkspace(await initConfig(process.cwd(), undefined, 'fixture', {
    mode: 'box', boxRoot: f.root, stateDir: f.init.config.stateDir,
  }));
  assert.equal(made.ok, true);
  await f.check.bind(f.root, made.workspace.ref);
  return { ...f, workspaceRef: made.workspace.ref };
}
function operation(read) {
  const binding = read.personView.document.handOff;
  assert.deepEqual(binding, { action: 'ai-request.add', textInput: 'text' });
  const actions = read.actions.filter(action => action.name === binding.action);
  assert.equal(actions.length, 1);
  return actions[0];
}

for (const route of ['shell', 'client']) test(`every successful box notes reply retains the workspace identity: ${route}`, async t => {
  const f = await box(t, { route });
  const description = await f.call('describe_workspace_sek');
  const tree = await f.call('workspace_tree_sek');
  const reader = retainedNovaReader(description);
  t.diagnostic(reader ? 'NOVA own DeclarationReader.check executed read-only' : 'NOVA checkout absent; envelope assertions only');
  reader?.check(tree);
  const check = reply => {
    assert.equal(reply.ok, true, JSON.stringify(reply));
    reader?.check(reply);
    assert.equal(Object.hasOwn(reply, 'code'), false);
    // NOVA shell/server/declaration-reader.mjs:80–91 rejects a successful
    // reply without the workspace retained from describe (READER_IDENTITY).
    assert.equal(reply.workspace?.ref, description.workspace);
    assert.deepEqual(reply.workspace, tree.workspace);
    return reply;
  };
  const write = async (tool, args) => {
    const saved = check(await f.call(tool, args));
    assert.equal(saved.outcome.code, 'SAVED');
    assert.deepEqual(check(await f.call(tool, args)).outcome, saved.outcome);
    assert.deepEqual(check(await f.call('operation_lookup_sek', { operationId: args.operationId })).outcome, saved.outcome);
    return saved;
  };
  if (route === 'shell') {
    await write('memo_add_sek', { workspaceRef: f.workspaceRef, operationId: randomUUID(), text: 'Fabricated memo' });
    await write('ai_request_add_workspace_sek', { workspaceRef: f.workspaceRef, scope: 'scope:workspace',
      operationId: randomUUID(), text: 'Fabricated workspace request' });
    await writeFile(join(f.root, 'note.txt'), 'Fabricated target');
    const read = await f.call('file_read_sek', { ref: workspaceReadRef('note.txt') });
    await write('ai_request_add_sek', { ...operation(read).args, operationId: randomUUID(), text: 'Fabricated file request' });
  } else {
    // The box client consumes requests placed in the same folder by the shell.
    const store = new NotesStore({ root: f.root, workspaceRef: f.workspaceRef, language: 'sv',
      caller: { route: 'shell', client: 'fabricated-shell' }, verifyWorkspace: async () => {} });
    await store.addMemo({ workspaceRef: f.workspaceRef, operationId: randomUUID(), text: 'Fabricated memo' });
    for (let i = 0; i < 2; i++) await store.add({ workspaceRef: f.workspaceRef, operationId: randomUUID(),
      text: 'Fabricated request', target: { kind: 'workspace', workspaceRef: f.workspaceRef } });
  }
  check(await f.call('memos_read_sek', { scopeRef: 'scope:workspace', componentId: 'memos' }));
  const requests = check(await f.call('ai_requests_read_sek', { scopeRef: 'scope:workspace', componentId: 'ai-requests' }));
  if (route === 'client') check(await f.call('next_step_sek'));
  for (const [index, row] of requests.content.entries()) {
    await write(route === 'client' && index === 0 ? 'ai_request_done_sek' : 'ai_request_drop_sek', {
      workspaceRef: f.workspaceRef, ref: row.ref, expectedRevision: row.revision, operationId: randomUUID(),
    });
  }
});

test('notes forms follow the route table and preserve ordinary box restrictions', async t => {
  for (const [mode, route] of [['box', 'shell'], ['box', 'client'], ['local', 'shell'], ['local', 'client']]) for (const connectionMode of ['local-stdio', 'bridged']) for (const boxShape of mode === 'box' ? ['legacy', 'elements'] : [undefined]) {
    const f = await logFixture(t, { mode, route, connectionMode, boxShape });
    const inventory = (await f.sdk.listTools()).tools;
    const notesEnabled = mode === 'box' || route === 'client' && connectionMode === 'local-stdio';
    const lookup = inventory.find(tool => tool.name === 'operation_lookup_sek');
    assert.deepEqual(lookup.annotations, { readOnlyHint: !notesEnabled, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    if (notesEnabled) {
      assert.match(lookup.description, /Uppslag av anteckningar kan slutföra en avbruten sparning/);
      assert.match(lookup.description, /may finish an interrupted save and tidy its temporary file, changing no study file/);
      assert.doesNotMatch(lookup.description, /inga sparningsposter ändras/);
    } else assert.match(lookup.description, /inga sparningsposter ändras/);
    for (const tool of inventory.filter(tool => /^ai_request_(done|drop)_sek$/.test(tool.name))) {
      assert.deepEqual(tool.annotations, { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false });
    }
    for (const tool of inventory.filter(tool => ['ai_request_add_sek', 'ai_request_add_workspace_sek', 'memo_add_sek'].includes(tool.name))) {
      assert.deepEqual(tool.annotations, { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false });
      assert.match(tool.description, /Never replaces an existing file\./);
    }
    for (const name of tools) {
      const offered = mode === 'box' && route === 'shell' || route === 'client' &&
        (mode === 'box' || connectionMode === 'local-stdio') &&
        (name.endsWith('read_sek') || mode === 'local' && name === 'memo_add_sek');
      assert.equal(inventory.some(tool => tool.name === name), offered, name);
      if (!offered) {
        assert.equal((await f.sdk.callTool({ name, arguments: {} })).isError, true);
      } else assert.equal(inventory.find(tool => tool.name === name).inputSchema.additionalProperties, false);
    }
    if (mode === 'box') for (const name of ['own_work_create', 'material_add_sek', 'init_course', 'init_workspace_sek'])
      assert.equal(inventory.some(tool => tool.name === name), false, name);
  }
});

for (const [name, bytes] of [['text.txt', Buffer.from('Fabricated text\r\n')], ['text.md', Buffer.from('# Fabricated\n')],
  ['inert.html', Buffer.from('<script>fabricated()</script>')], ['binary.bin', Buffer.from([0, 255, 1])], ['empty.txt', Buffer.alloc(0)]]) {
  test(`box shell binds C45 hand-off to raw revision: ${name}`, async t => {
    const f = await box(t);
    await writeFile(join(f.root, name), bytes);
    const description = await f.call('describe_workspace_sek');
    const inventory = (await f.sdk.listTools()).tools;
    for (const reader of ['file_read_sek', 'workspace_file_sek']) {
      const read = await f.call(reader, { ref: workspaceReadRef(name) });
      const action = operation(read);
      assert.equal(personViewSchema.safeParse(read.personView).success, true);
      assert.equal(action.revisionArg, 'expectedRevision');
      assert.equal(action.operationIdField, 'operationId');
      assert.deepEqual(action.args, { workspaceRef: f.workspaceRef, ref: read.ref, expectedRevision: read.revision, range: null });
      assert.deepEqual(documentHandOffEvidence(read, description, inventory), { fault: null, missingCodes: [] });
      assert.equal(propertyFormRetirementEvidence(read, description).fault, null);
      const saved = await f.call(action.tool, { ...action.args, text: '  Fabricated wish\r\n\u00e5  ', operationId: randomUUID() });
      assert.equal(saved.effect, 'confirmed', JSON.stringify(saved));
      assert.deepEqual(await readFile(join(f.root, name)), bytes);
    }
  });
}

test('hand-off replay and lookup retain the outcome after the target changes; changed words conflict', async t => {
  const f = await box(t);
  await writeFile(join(f.root, 'note.txt'), 'Fabricated original');
  const read = await f.call('file_read_sek', { ref: workspaceReadRef('note.txt'), range: { offset: 2, length: 5 } });
  const action = operation(read), args = { ...action.args, text: 'Fabricated exact words', operationId: randomUUID() };
  assert.deepEqual(action.args.range, { offset: 2, length: 5 });
  const saved = await f.call(action.tool, args);
  assert.equal(saved.effect, 'confirmed');
  const bytes = await readFile(join(f.root, saved.path));
  assert.ok(bytes.toString().endsWith(args.text));
  const header = JSON.parse(bytes.toString().split('\n')[1]);
  assert.deepEqual(header.target, { kind: 'file', path: 'note.txt', revision: read.revision, range: { offset: 2, length: 5 } });
  assert.deepEqual(header.provenance, { tool: 'ai_request_add_sek', route: 'shell', client: 'stdio' });
  await writeFile(join(f.root, 'note.txt'), 'Fabricated changed');
  const replay = await f.call(action.tool, args);
  assert.deepEqual(replay.outcome, saved.outcome);
  assert.deepEqual((await f.call('operation_lookup_sek', { operationId: args.operationId })).outcome, saved.outcome);
  assert.equal((await f.call(action.tool, { ...args, text: 'Different words' })).code, 'OPERATION_CONFLICT');
  assert.equal((await f.call(action.tool, { ...args, operationId: randomUUID() })).code, 'REVISION_CONFLICT');
  assert.deepEqual(await readFile(join(f.root, saved.path)), bytes);
});

test('method installation targets are explained and refused; method deliveries have no hand-off', async t => {
  const f = await box(t);
  const read = await f.call('file_read_sek', { ref: workspaceReadRef('mallar/foundation.md') });
  assert.equal(read.personView.document.handOff, undefined);
  assert.match(read.handOffUnavailable.personTexts.en, /Method texts/);
  assert.equal(read.personView.firstSentence, '/handOffUnavailable/personTexts');
  const refused = await f.call('ai_request_add_sek', { workspaceRef: f.workspaceRef, ref: read.ref,
    expectedRevision: read.revision, range: null, text: 'Fabricated request', operationId: randomUUID() });
  assert.equal(refused.code, 'METHOD_EXCLUDED');
  const description = await f.call('describe_workspace_sek');
  const releaseIdentity = description.components.find(component => component.kind === 'methods').releaseIdentity;
  const delivered = await f.call('method_read_sek', { id: 'foundation', releaseIdentity });
  assert.equal(JSON.stringify(delivered).includes('handOff'), false);
});

test('workspace hand-off and memo form save exact words with retained lookup', async t => {
  const f = await box(t);
  const description = await f.call('describe_workspace_sek');
  assert.equal(description.readOnly, false);
  const scope = description.scopes.find(scope => scope.ref === 'scope:workspace');
  assert.deepEqual(scope.handOff, { action: 'ai-request.add', textInput: 'text' });
  assert.deepEqual(scope.topBar.map(item => item.componentId), ['service-course', 'memos', 'ai-requests']);
  assert.equal(scopeHandOffEvidence(description, (await f.sdk.listTools()).tools).fault, null);
  for (const [name, text] of [['ai_request_add_workspace_sek', '  Fabricated workspace\r\n'], ['memo_add_sek', '\ufeff  Fabricated memo\r\n\u00e5']]) {
    const args = { workspaceRef: f.workspaceRef, text, operationId: randomUUID(), ...(name.includes('workspace') ? { scope: 'scope:workspace' } : {}) };
    const saved = await f.call(name, args);
    assert.equal(saved.effect, 'confirmed', JSON.stringify(saved));
    const bytes = await readFile(join(f.root, saved.path));
    assert.ok(bytes.toString().endsWith(text));
    if (name === 'memo_add_sek') assert.deepEqual(bytes, Buffer.from(text));
    assert.deepEqual((await f.call(name, args)).outcome, saved.outcome);
    assert.deepEqual((await f.call('operation_lookup_sek', { operationId: args.operationId })).outcome, saved.outcome);
  }
});

test('C35 component reads are fully bound, create nothing, and memos have just one text input', async t => {
  const f = await box(t), before = await snapshot(f.root);
  const description = await f.call('describe_workspace_sek'), inventory = (await f.sdk.listTools()).tools;
  const evidence = topBarEvidence(description, inventory, 'scope:workspace');
  assert.deepEqual({ fault: evidence.fault, missingCodes: evidence.missingCodes }, { fault: null, missingCodes: [] });
  assert.deepEqual(evidence.entries.map(({ entry }) => entry.componentId), ['service-course', 'memos', 'ai-requests']);
  let memoAdd;
  for (const { entry, call } of evidence.entries.filter(({ entry }) => entry.componentId !== 'service-course')) {
    assert.deepEqual(componentReadBindingEvidence(description, entry, inventory, { wholeSchema: true }).missingCodes, []);
    const page = await f.call(call.tool, call.args);
    assert.equal(page.ok, true);
    assert.deepEqual(page.content, []);
    assert.equal(page.coverage.complete, true);
    if (entry.componentId === 'memos') {
      const add = page.actions.find(action => action.tool === 'memo_add_sek');
      assert.deepEqual(Object.keys(add.inputSchema.properties).sort(), ['operationId', 'text', 'workspaceRef']);
      assert.deepEqual(add.fieldLabels.text, { sv: 'Min anteckning', en: 'My note' });
      memoAdd = add;
    }
  }
  assert.deepEqual(await snapshot(f.root), before);
  const saved = await f.call(memoAdd.tool, { ...memoAdd.args, text: 'Fabricated memo', operationId: randomUUID() });
  assert.equal(saved.effect, 'confirmed');
  assert.ok(operation(await f.call('file_read_sek', { ref: saved.ref })));
  assert.equal(description.scopes.some(scope => Object.hasOwn(scope, 'serves')), false);
});

test('paginated component reads keep exact words and bind the continuation', async t => {
  const f = await box(t);
  const words = ['  Fabricated one\r\n', 'Fabricated two\u00e5'];
  for (const text of words) await f.call('memo_add_sek', { workspaceRef: f.workspaceRef, text, operationId: randomUUID() });
  const args = { scopeRef: 'scope:workspace', componentId: 'memos', limit: 1 };
  const first = await f.call('memos_read_sek', args);
  assert.equal(first.content.length, 1);
  assert.equal(first.content[0].text, words[1]);
  const next = first.actions.find(action => action.name === 'memos.continue');
  assert.deepEqual(next.args, { ...args, cursor: first.nextCursor });
  const second = await f.call(next.tool, next.args);
  assert.equal(second.content[0].text, words[0]);
  assert.equal(second.nextCursor, null);
});

test('revision beyond the hash bound has an explicit reason and no hand-off', async t => {
  const f = await box(t);
  await writeFile(join(f.root, 'large.bin'), '');
  await truncate(join(f.root, 'large.bin'), 16 * 1024 * 1024 + 1);
  const reply = await f.call('file_read_sek', { ref: workspaceReadRef('large.bin'), range: { offset: 0, length: 1 } });
  assert.equal(reply.ok, true);
  assert.equal(reply.revision, null);
  assert.match(reply.handOffUnavailable.personTexts.en, /revision cannot be checked/);
  assert.equal(reply.personView.firstSentence, '/handOffUnavailable/personTexts');
  assert.equal(reply.actions?.some(action => action.name === 'ai-request.add') ?? false, false);
});

test('notes refuse a stale workspace and strict tools reject extra person inputs', async t => {
  const f = await box(t);
  const args = { workspaceRef: f.workspaceRef + '-stale', text: 'Fabricated memo', operationId: randomUUID() };
  const reply = await f.call('memo_add_sek', args);
  assert.equal(reply.effect, 'none');
  assert.equal(reply.code, 'WORKSPACE_BINDING_CHANGED');
  const wrong = await f.sdk.callTool({ name: 'memo_add_sek', arguments: { ...args, workspaceRef: f.workspaceRef, title: 'Unwanted title' } });
  assert.equal(wrong.isError, true);
  await assert.rejects(readFile(join(f.root, 'Memon', 'Unwanted title.txt')));
});

test('the two supplied box texts remain exact', () => {
  assert.deepEqual(boxDescriptionAddition, {
    sv: 'Här kan du också spara AI-uppdrag och memon. När du sparar ett uppdrag eller memo ändras inte filen det gäller.',
    en: 'You can also save AI requests and memos here. Saving a request or memo leaves the file it concerns unchanged.',
  });
  assert.deepEqual(boxStorage, {
    sv: 'Studiemappen, AI-uppdragen och dina memon ligger i lådan, på servern där Sekundanten körs. Sparning skickar inget till en AI-klient. Sekundanten kan ändra ett uppdrags läge; andra studiefiler ändras inte här. Metodleveranser loggas som tidigare.',
    en: "The study folder, AI requests and your memos are kept in the box, on the server where Sekundanten runs. Saving sends nothing to an AI client. Sekundanten can change a request's state; other study files stay unchanged here. Method deliveries are logged as before.",
  });
});

test('declared current and earlier course method paths stay excluded after hand edits', async t => {
  const f = await box(t), name = 'Fabricated course';
  const made = await f.courses.createForSetup(f.root, f.workspaceRef, name, { label: { sv: name, en: name }, files: [] });
  assert.equal(made.ok, true, JSON.stringify(made));
  const course = `kurser/${name}`;
  for (const folder of ['method', 'metod']) {
    if (folder === 'metod') await rename(join(f.root, course, 'method'), join(f.root, course, folder));
    const path = `${course}/${folder}/foundation.md`;
    await writeFile(join(f.root, path), 'Fabricated hand edit of an installed method.');
    const read = await f.call('file_read_sek', { ref: workspaceReadRef(path) });
    assert.equal(read.ok, true);
    assert.equal(read.personView.document.handOff, undefined);
    assert.match(read.handOffUnavailable.personTexts.en, /Method texts/);
    const refused = await f.call('ai_request_add_sek', { workspaceRef: f.workspaceRef, ref: read.ref,
      expectedRevision: read.revision, range: null, text: 'Fabricated wish', operationId: randomUUID() });
    assert.equal(refused.code, 'METHOD_EXCLUDED');
  }
  const ordinary = `${course}/notes/foundation.md`;
  await writeFile(join(f.root, ordinary), 'Fabricated ordinary note with a method-like name.');
  assert.ok(operation(await f.call('file_read_sek', { ref: workspaceReadRef(ordinary) })));
});

test('notes lookup preserves an uncertain publication and never invents a second save', async t => {
  const f = await box(t), operationId = randomUUID();
  const args = { workspaceRef: f.workspaceRef, text: 'Fabricated uncertainty', operationId };
  const saved = await f.call('memo_add_sek', args);
  const recordPath = join(f.root, '_system/notes/operations', operationId + '.json');
  const record = JSON.parse(await readFile(recordPath));
  record.state = 'prepared';
  record.outcome = { ...record.outcome, status: 'unknown', effect: 'unknown', code: 'UNKNOWN', revision: null };
  await writeFile(recordPath, JSON.stringify(record), { mode: 0o600 });
  await rm(join(f.root, saved.path));
  const looked = await f.call('operation_lookup_sek', { operationId });
  assert.equal(looked.effect, 'unknown');
  assert.equal(looked.code, 'UNKNOWN');
  const replay = await f.call('memo_add_sek', args);
  assert.equal(replay.effect, 'unknown');
  await assert.rejects(readFile(join(f.root, saved.path)), { code: 'ENOENT' });
});

test('lookup during an admitted notes writer reports UNKNOWN before a record exists', { concurrency: false }, async t => {
  const f = await box(t), operationId = randomUUID(), original = NotesStore.prototype.addMemo;
  let release, entered;
  const held = new Promise(resolve => { release = resolve; }), started = new Promise(resolve => { entered = resolve; });
  NotesStore.prototype.addMemo = async function(input) { entered(); await held; return original.call(this, input); };
  const writing = f.call('memo_add_sek', { workspaceRef: f.workspaceRef, operationId, text: 'Fabricated held memo' });
  try {
    await started;
    const lookup = await f.call('operation_lookup_sek', { operationId });
    assert.equal(lookup.code, 'UNKNOWN');
    assert.equal(lookup.effect, 'unknown');
  } finally { release(); NotesStore.prototype.addMemo = original; await writing; }
});

test('a missing unrelated layout folder does not turn an admitted file read into a refusal', async t => {
  const f = await box(t);
  await writeFile(join(f.root, 'note.txt'), 'Fabricated surviving file');
  await rm(join(f.root, 'kurser'), { recursive: true });
  const read = await f.call('file_read_sek', { ref: workspaceReadRef('note.txt') });
  assert.equal(read.ok, true);
  assert.equal(read.content, 'Fabricated surviving file');
  const action = operation(read);
  const refused = await f.call(action.tool, { ...action.args, text: 'Fabricated wish', operationId: randomUUID() });
  assert.equal(refused.code, 'WORKSPACE_BINDING_CHANGED');
  assert.equal(refused.effect, 'none');
});

test('the production stdio box excludes course method targets without enabling course creation', async t => {
  const f = await box(t), name = 'Fabricated stdio course';
  const made = await f.courses.createForSetup(f.root, f.workspaceRef, name, { label: { sv: name, en: name }, files: [] });
  assert.equal(made.ok, true);
  const client = new Client({ name: 'fabricated-notes-box', version: '1' });
  cleanupAfterTest(t, () => client.close(), 'close');
  await client.connect(new StdioClientTransport({ command: process.execPath, cwd: process.cwd(), stderr: 'pipe',
    args: ['dist/index.js', '--bundle', f.path, '--mode', 'box', '--route', 'shell', '--client-label', 'fabricated-notes-box',
      '--box-workspace', f.root, '--log-dir', f.logs],
    env: { ...await serviceEnvironment(t), ...await credentialEnvironment(t), SEKUNDANTEN_STATE_DIR: f.init.config.stateDir } }));
  const call = async (name, args) => (await client.callTool({ name, arguments: args })).structuredContent;
  const read = await call('file_read_sek', { ref: workspaceReadRef(`kurser/${name}/method/foundation.md`) });
  assert.equal(read.ok, true);
  assert.equal(read.personView.document.handOff, undefined);
  assert.match(read.handOffUnavailable.personTexts.en, /Method texts/);
  const refused = await call('ai_request_add_sek', { workspaceRef: f.workspaceRef, ref: read.ref,
    expectedRevision: read.revision, range: null, text: 'Fabricated wish', operationId: randomUUID() });
  assert.equal(refused.code, 'METHOD_EXCLUDED');
  assert.equal((await client.listTools()).tools.some(tool => tool.name === 'init_course'), false);
  await rm(join(f.root, `kurser/${name}/_system/kurs.json`));
  const uncertain = await call('file_read_sek', { ref: read.ref });
  assert.equal(uncertain.ok, true);
  assert.equal(uncertain.personView.document.handOff, undefined);
  assert.match(uncertain.handOffUnavailable.personTexts.en, /cannot be checked/);
  assert.equal((await call('ai_request_add_sek', { workspaceRef: f.workspaceRef, ref: read.ref,
    expectedRevision: read.revision, range: null, text: 'Fabricated uncertain wish', operationId: randomUUID() })).code, 'TARGET_UNAVAILABLE');
});
