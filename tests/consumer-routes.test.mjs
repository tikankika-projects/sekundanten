import { testTime } from './time.mjs';
import { pathToFileURL } from 'node:url';
import { protectCredential } from '../tools/fixture-credential.mjs';
import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { chmod, cp, link, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import Ajv from 'ajv';
import Ajv2020 from 'ajv/dist/2020.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { initConfig, WorkspaceInit } from '../dist/init-workspace.js';
import { initWorkspace } from '../vendor/init-basis/basis.mjs';
import { publicationName } from '../dist/publication-temporary.js';
import { workspaceReadRef } from '../dist/workspace-read.js';
import { runDeclarationChecks } from './contract-processes/declarations.mjs';
import { validDeclaredAction, declaredActionEvidence } from './contract-processes/declared-actions.mjs';
import { checkSchemaArtefact, readSchemaArtefact } from './contract-processes/declaration-schema.mjs';
import { rows as readRows, cleanupAfterTest, methodReply, methodTools, checkoutDiagnostics, chosenRootFixture, fixture, snapshotWithoutCallLog, temporaryDirectory } from './helpers.mjs';

const sessionRefusal = 'Shellanslutningens behörighetsfil är inte längre giltig. Inget gjordes.\nThe shell route’s credential file is no longer valid. Nothing was done.';

const setupTools = ['init_workspace_sek', 'upgrade_workspace_sek', 'init_context_sek', 'init_course'];
const call = async (client, name, args = {}) => (await client.callTool({ name, arguments: args })).structuredContent;

// Reply snapshots come from the real stdio connection. The kit remains a
// consumer model: these checks exercise no renderer or resource loader.
async function declarationEvidence(t, description, document, partial, empty) {
  const artefact = await readSchemaArtefact('0.0.19');
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  const validate = ajv.compile(artefact.schema);
  validate(description);
  const errors = validate.errors ?? [];
  assert.deepEqual(errors.map(({ instancePath, keyword, params }) => ({ instancePath, keyword, params })),
    description.callLog ? ['maxBytes', 'retentionDays'].map(missingProperty => ({
      instancePath: '/callLog', keyword: 'required', params: { missingProperty },
    })) : []);
  t.diagnostic(`full describe schema: ${errors.length} errors, only agreed callLog bounds`);
  const hint = ajv.getSchema(artefact.schema.$id + '#/$defs/personView');
  for (const reply of [description, document, partial, empty]) assert.equal(hint(reply.personView), true);
  const generic = { firstSentence: null, view: 'generic', document: undefined };
  const rendered = document.personView.initialView === 'document'
    ? { firstSentence: null, view: 'document', document: { source: document.body, format: 'markdown', view: 'rendered' } } : generic;
  const absent = structuredClone(description); delete absent.personView;
  const unknown = { ...description, personView: { unknown: true } };
  const inputs = new Map([
    ['view-alpha', [description, { ...generic, firstSentence: description.description.sv }]],
    ['view-beta', [document, rendered]],
    ['view-absent', [absent, generic]],
    ['view-unknown', [unknown, generic]],
    ['view-unsafe', [document, rendered]],
    ['view-partial', [partial, generic]],
    ['view-absent-empty', [empty, generic]],
    ['view-attach-without-feed', [description, { ...generic, firstSentence: description.description.sv }]],
  ]);
  const report = await runDeclarationChecks({
    amendment018Service: { async open(channel) { return { calls: [], async close() {}, async read() {
      return channel === 'schema-artefact' ? { version: '0.0.19', ...artefact } : {};
    } }; } },
    amendment018: { async observe(i) { return { schema: i.schema, fixtures: i.fixtures }; } },
    amendment019Service: { async open(channel) { return { calls: [], async close() {}, async read() {
      const entry = inputs.get(channel);
      return entry ? { data: entry[0], expected: entry[1], description, collection: entry[0] } : {};
    } }; } },
    amendment019: { async observe(i) { return { data: i.data, ...i.expected, source: i.expected.document?.source,
      emptyText: i.collection.emptyText, executable: false, resources: [] }; } },
  });
  for (const element of ['declare.person_view', 'declare.schema_artefact']) {
    const row = report.rows.find(row => row.element === element);
    assert.equal(row.status, 'pass', JSON.stringify(row));
    t.diagnostic(`${element}: ${row.status}; ${row.evidence}`);
  }
  assert.equal(report.modelOnly, true);
  t.diagnostic(`declaration rows: ${JSON.stringify(report.rows.reduce((counts, row) => ({ ...counts, [row.status]: (counts[row.status] ?? 0) + 1 }), {}))}`);
}

test('pinned declaration schema artefacts pass their supplied positive and negative fixtures', async t => {
  for (const version of ['0.0.18', '0.0.19']) {
    const verdict = await checkSchemaArtefact(version);
    assert.equal(verdict.status, 'pass', JSON.stringify(verdict));
    t.diagnostic(`${version}: ${JSON.stringify(verdict)}`);
  }
});
// A trailing LF is stripped; a trailing CR plus the test's appended LF becomes CRLF.
// Either can leave only 31 credential bytes rather than the intended 32.
function credentialBytes() {
  let bytes;
  do { bytes = randomBytes(32); } while (bytes.at(-1) === 10 || bytes.at(-1) === 13);
  return bytes;
}
async function provision(t, bound = true, parentFixture) {
  const f = await fixture(undefined, { production: true }); cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  const parent = parentFixture ?? await temporaryDirectory(t, 'sek-route-'), allowed = join(parent, 'visible'), state = join(parent, 'state');
  await mkdir(allowed);
  const credential = join(parent, 'credential');
  await writeFile(credential, credentialBytes(), { mode: 0o600 });
  await protectCredential(credential);
  const init = await WorkspaceInit.configure(process.cwd(), allowed, 'fixture', { stateDir: state });
  const location = join(allowed, 'study');
  let workspaceRef;
  if (bound) {
    const proposal = await init.run({ location });
    const made = await init.run({ location, confirm: proposal.confirmation.token });
    assert.equal(made.ok, true); workspaceRef = made.workspace.ref;
  }
  const args = [resolve('dist/index.js'), '--bundle', f.path, '--workspace-parent', allowed,
    '--log-dir', await checkoutDiagnostics(t, 'routes')];
  const env = { ...process.env, SEKUNDANTEN_STATE_DIR: state, SEKUNDANTEN_SHELL_CREDENTIAL_FILE: credential };
  return { args, env, credential, parent, allowed, state, location, workspaceRef };
}
async function connect(t, f, extra = [], capabilities = {}, name = 'shell') {
  const client = new Client({ name, version: '1' }, { capabilities });
  let questions = 0;
  if (capabilities.elicitation) client.setRequestHandler(ElicitRequestSchema, async () => { questions++; return { action: 'decline' }; });
  const transport = new StdioClientTransport({ command: process.execPath, args: [...f.args, '--client-label', 'fabricated-reader', ...extra], env: f.env, cwd: process.cwd(), stderr: 'pipe' });
  cleanupAfterTest(t, () => client.close(), 'close');
  await client.connect(transport);
  return { client, questions: () => questions };
}

for (const route of ['client', 'shell']) for (const mode of ['local', 'box']) for (const bound of [false, true]) {
  test(`all declared actions pass the shared predicate: ${route}/${mode}, bound ${bound}`, async t => {
    const f = await provision(t, bound), { client } = await connect(t, f, ['--route', route, '--mode', mode]);
    const description = await call(client, mode === 'local' && route === 'client' ? 'init_workspace_sek' : 'describe_workspace_sek',
      mode === 'local' && route === 'client' ? { location: f.location } : {});
    const tools = (await client.listTools()).tools;
    const owners = [description, ...description.scopes, ...(description.components ?? [])];
    const actions = owners.flatMap(owner => [...(owner.actions ?? []), ...(owner.operations ?? [])]);
    if (route === 'client' && mode === 'local' && !bound) {
      assert.equal(actions.length, 0);
      assert.equal(tools.some(tool => tool.name === 'describe_workspace_sek'), false);
      const row = (await runDeclarationChecks({})).rows.find(row => row.element === 'declare.operations');
      assert.equal(row.status, 'not testable');
      t.diagnostic('not testable: the unbound local client supplies no action declaration; no shared action-predicate claim.');
      return;
    }
    assert.ok(actions.length, 'The real declaration supplies actions');
    const invalid = actions.filter(action => !validDeclaredAction(action, tools, description.language))
      .map(action => ({ name: action.name, label: action.label, evidence: declaredActionEvidence(action, tools, description.language) }));
    assert.deepEqual(invalid, []);
  });
}

for(const route of ['client','shell'])test(`box instructions name only tools it offers: ${route}`,async t=>{
  const f=await provision(t),{client}=await connect(t,f,['--route',route,'--mode','box']);
  const instructions=client.getInstructions(),tools=(await client.listTools()).tools.map(tool=>tool.name);
  assert.doesNotMatch(instructions,/support_discover|support_prepare|method_read_sek|sekundanten_start|init_workspace_sek|init_context_sek|init_course|own_work_|material_add_sek/);
  for(const name of ['describe_workspace_sek','workspace_tree_sek','file_read_sek']){assert.ok(tools.includes(name));assert.ok(instructions.includes(name));}
  assert.match(instructions,/read-only/);assert.match(instructions,/administrator/);
});

test('lookup label describes checking a save in both languages', async t => {
  const f = await provision(t), { client } = await connect(t, f, ['--route', 'shell']);
  const description = await call(client, 'describe_workspace_sek');
  const scope = description.scopes.find(scope => scope.ref === 'scope:workspace');
  const label = { sv: 'Kontrollera en sparning eller ändring', en: 'Check a save or edit' };
  assert.deepEqual(scope.operations.find(operation => operation.name === 'lookup').label, label);
  assert.equal([...(scope.actions??[]),...(scope.operations??[])].filter(action=>action.tool==='operation_lookup_sek').length,1);
  assert.equal(scope.actions.some(action => action.name === 'lookup'),false);
});

test('shell refusals supply plain Swedish and English without changing files', async t => {
  const f = await provision(t), { client } = await connect(t, f, ['--route', 'shell']);
  const before = await snapshotWithoutCallLog(f.location);
  const description = await call(client, 'describe_workspace_sek');
  const needs = description.personTexts.codes.NEEDS_CONFIRMATION;
  assert.deepEqual(needs, { sv: 'Du har inte bekräftat det här steget ännu. Inget har ändrats.',
    en: 'You have not confirmed this step yet. Nothing has changed.' });
  const replies = [
    await call(client, 'file_read_sek', { ref: 1 }),
    await call(client, 'file_read_sek', { ref: 'invalid' }),
    await call(client, 'material_add_sek', {}),
    methodReply(await client.callTool({ name: 'method_read_sek', arguments: { id: 'entry', releaseIdentity: 'old' } })),
  ];
  for (const reply of replies) {
    assert.equal(reply.ok, false);
    assert.equal(reply.effect, 'none');
    assert.equal(reply.personView.firstSentence, '/personTexts');
    assert.equal(reply.message, reply.personTexts.sv);
    for (const language of ['sv', 'en']) assert.ok(reply.personTexts[language]?.trim());
  }
  assert.equal(replies[0].personTexts.en, 'The request could not be read. Nothing has changed.');
  assert.equal(replies[3].personTexts.en, 'The release in the request does not match the one running. Nothing was done. Fetch the method support again.');
  assert.deepEqual(await snapshotWithoutCallLog(f.location), before);
});

for (const name of ['Constructed\u202e.md', ...(process.platform === 'win32' ? [] : ['Constructed\n.md'])]) {
  test(`saved sentences after a hand rename use safe prose: ${JSON.stringify(name)}`, async t => {
    const f = await provision(t), { client } = await connect(t, f, ['--route', 'shell']);
    const request = { operationId: randomUUID(), title: 'Constructed rename', text: 'Constructed text.' };
    const saved = await call(client, 'own_work_create', request);
    await rename(join(f.location, saved.folder, saved.name), join(f.location, saved.folder, name));
    const replay = await call(client, 'own_work_create', request);
    assert.equal(replay.state, 'confirmed');
    assert.deepEqual(replay.savedText, { sv: 'Sparat.', en: 'Saved.' });
    assert.equal(replay.name, name);
    assert.equal(replay.message, 'Sparat.');
    const current = await call(client, 'own_work_read', { target: saved.target });
    const edit = { target: saved.target, operationId: randomUUID(), expectedRevision: current.document.revision,
      changes: { properties: { set: { title: 'Constructed edit' } } } };
    const committed = await call(client, 'own_work_commit', edit);
    assert.equal(committed.state, 'confirmed');
    assert.deepEqual(committed.savedText, { sv: 'Sparat.', en: 'Saved.' });
    assert.deepEqual((await call(client, 'own_work_commit', edit)).savedText, committed.savedText);
    const checked = await call(client, 'operation_lookup_sek', { operationId: edit.operationId });
    assert.equal(checked.ok, true); assert.deepEqual(checked.receipt, committed.receipt);
  });
}

test('client read replies do not duplicate text for a document view', async t => {
  const f = await provision(t), { client } = await connect(t, f, ['--route', 'client']);
  const saved = await call(client, 'own_work_create', { operationId: randomUUID(), title: 'Constructed size', text: 'Constructed line.\n'.repeat(1024) });
  const copies = [];
  for (const [tool, args] of [
    ['file_read_sek', { ref: saved.receipt.ref }],
    ['workspace_file_sek', { ref: saved.receipt.ref }],
    ['own_work_read', { target: saved.target }],
  ]) {
    const reply = await client.callTool({ name: tool, arguments: args });
    const data = reply.structuredContent;
    t.diagnostic(`${tool}: reply ${Buffer.byteLength(JSON.stringify(reply))} bytes; data ${Buffer.byteLength(JSON.stringify(data))} bytes`);
    copies.push(Object.hasOwn(tool === 'own_work_read' ? data.document : data, 'body'), Object.hasOwn(data.personView ?? {}, 'document'));
  }
  assert.deepEqual(copies, [false, false, false, false, true, false]);
});

for (const route of ['client', 'shell']) for (const mode of ['local', 'box']) for (const bound of [false, true]) {
  test(`real describe pinned schema ${mode}/${route}/${bound ? 'bound' : 'unbound'}`, async t => {
    const f = await provision(t, bound), { client } = await connect(t, f, ['--route', route, '--mode', mode]);
    if (mode === 'local' && route === 'client') {
      assert.equal((await client.listTools()).tools.some(tool => tool.name === 'describe_workspace_sek'), false);
      assert.equal((await client.callTool({ name: 'describe_workspace_sek', arguments: {} })).isError, true);
      t.diagnostic('Client describe schema evidence is unavailable: the tool is absent on this route.');
      return;
    }
    const description = await call(client, 'describe_workspace_sek');
    const artefact = await readSchemaArtefact('0.0.19');
    const validate = new Ajv2020({ strict: false, allErrors: true }).compile(artefact.schema);
    validate(description);
    const errors = validate.errors ?? [];
    t.diagnostic(`schema errors: ${errors.length}`);
    assert.deepEqual(errors.map(({ instancePath, keyword, params }) => ({ instancePath, keyword, params })),
      description.callLog ? ['maxBytes', 'retentionDays'].map(missingProperty => ({
        instancePath: '/callLog', keyword: 'required', params: { missingProperty },
      })) : []);
    const tools = new Set((await client.listTools()).tools.map(tool => tool.name));
    for (const container of [...description.scopes, ...description.components])
      for (const operation of container.operations ?? []) assert.ok(tools.has(operation.tool), operation.tool);
  });
}

for (const route of ['client', 'shell']) {
  test(`real stdio ${route}: supplied person views preserve source, receipts and technical fields`, async t => {
    const f = await provision(t), { client } = await connect(t, f, ['--route', route]);
    const described = route === 'shell' ? await call(client, 'describe_workspace_sek') : undefined;
    if (described) {
      assert.deepEqual(described.personView, { textFields: ['/description'], firstSentence: '/description', initialView: 'generic' });
      assert.equal(described.description.sv, 'Sekundanten ger metodstöd för ditt lärande och kan spara dina egna texter.');
      assert.ok(described.components.some(component => component.folder === 'Eget material'));
    } else assert.equal((await client.listTools()).tools.some(tool => tool.name === 'describe_workspace_sek'), false);
    const request = { operationId: randomUUID(), title: 'Fabricated view', text: '# Constructed text\n\n<script>inert</script>\n![Inert](https://invalid.example/image)\n' };
    const saved = await call(client, 'own_work_create', request);
    assert.deepEqual(saved.savedText, { sv: `Sparat: ${saved.name}.`, en: `Saved: ${saved.name}.` });
    assert.deepEqual(saved.personView, { textFields: ['/savedText'], firstSentence: '/savedText', initialView: 'generic' });
    assert.equal(saved.receipt.operationId, request.operationId);
    assert.deepEqual(await call(client, 'own_work_create', request), saved);
    const raw = await readFile(join(f.location, saved.folder, saved.name), 'utf8');
    let document, partial;
    for (const tool of ['file_read_sek', 'workspace_file_sek']) {
      const read = await call(client, tool, { ref: saved.receipt.ref });
      assert.equal(read.content, raw);
      if (route === 'shell') {
        assert.equal(read.format, 'markdown');
        assert.equal(read.body, '\n# ' + request.title + '\n\n' + request.text);
        assert.doesNotMatch(read.body, /<!-- sek:block:/);
        assert.match(read.body, /<script>inert<\/script>/);
        assert.deepEqual(read.personView, { textFields: [], initialView: 'document', document: { field: '/body', format: 'markdown', view: 'rendered' } });
      } else {
        assert.equal(Object.hasOwn(read, 'body'), false);
        assert.equal(Object.hasOwn(read.personView, 'document'), false);
      }
      document = read;
      partial = await call(client, tool, { ref: saved.receipt.ref, range: { offset: 0, length: 3 } });
      assert.equal(partial.personView.initialView, 'generic');
    }
    const native = await call(client, 'own_work_read', { target: saved.target });
    if (route === 'shell') assert.equal(native.document.content, raw);
    if (route === 'shell') {
      assert.deepEqual(native.personView.document, { field: '/document/body', format: 'markdown', view: 'rendered' });
      assert.equal(native.document.body, '\n# ' + request.title + '\n\n' + request.text);
    }
    else {
      assert.equal(native.document.body, raw.slice(raw.indexOf('\n---\n') + 5));
      assert.equal(Object.hasOwn(native.document, 'content'), false);
      assert.equal(Object.hasOwn(native, 'personView'), false);
      assert.equal(Object.hasOwn(native, 'format'), false);
    }
    if (route === 'shell') assert.equal(native.format, 'markdown');
    const settled = await call(client, 'operation_lookup_sek', { operationId: request.operationId });
    assert.deepEqual(settled.receipt, saved.receipt);
    const edit = { target: saved.target, operationId: randomUUID(), expectedRevision: native.document.revision,
      changes: { properties: { set: { title: 'Constructed revision', note: 'Constructed property' } } } };
    const committed = await call(client, 'own_work_commit', edit);
    assert.equal(committed.state, 'confirmed');
    const after = await call(client, 'own_work_read', { target: saved.target });
    assert.equal(after.document.properties.note, 'Constructed property');
    if (route === 'shell') {
      assert.match(after.document.content, /Constructed property/);
      assert.doesNotMatch(after.document.body, /Constructed property|<!-- sek:block:/);
    }
    assert.deepEqual(committed.savedText, saved.savedText);
    assert.deepEqual(committed.personView, saved.personView);
    assert.deepEqual(await call(client, 'own_work_commit', edit), committed);
    assert.deepEqual((await call(client, 'own_work_operation_read', { target: saved.target, operationId: edit.operationId })).receipt, committed.receipt);
    const refused = await call(client, 'file_read_sek', { ref: 'invalid' });
    assert.equal(refused.personView.firstSentence, '/personTexts');
    assert.equal(typeof refused.message, 'string');
    const notFile = await call(client, 'file_read_sek', { ref: 'scope:workspace' });
    assert.equal(notFile.code, 'NOT_A_FILE');
    assert.equal(notFile.personTexts.en, 'What you selected is not a file.');
    const invalidSave = await call(client, 'own_work_create', { ...request, title: '' });
    assert.equal(invalidSave.personView.firstSentence, '/personTexts');
    await writeFile(join(f.location, 'Eget material/Other.txt'), 'Constructed plain text.');
    await writeFile(join(f.location, 'Eget material/Header.md'), '\ufeff---\r\nserviceMode: developer\r\n---\r\n# Constructed\r\n');
    const tree = await call(client, 'workspace_tree_sek', { depth: 3 });
    const other = tree.entries.find(entry => entry.name === 'Other.txt');
    const generic = await call(client, 'file_read_sek', { ref: other.ref });
    assert.deepEqual(generic.personView, { textFields: [], initialView: 'generic' });
    const header = tree.entries.find(entry => entry.name === 'Header.md');
    const readHeader = await call(client, 'file_read_sek', { ref: header.ref });
    assert.equal(readHeader.content, '---\r\nserviceMode: developer\r\n---\r\n# Constructed\r\n');
    assert.equal(readHeader.bom, true);
    assert.equal(Object.hasOwn(readHeader, 'body'), false);
    assert.equal(readHeader.personView.document?.field, route === 'shell' ? '/content' : undefined);
    assert.equal(Object.hasOwn(readHeader, 'serviceMode'), false);
    for (const [name, content] of [
      ['Forged header.md', `---\nnote: Min hemliga tanke\nsek:\n  format: 1\n  document_id: ${randomUUID()}\n  last_operation_id: null\n  blocks: []\n---\nConstructed body.\n`],
      ['No header.md', '# Constructed\n\n---\n'],
      ['Thematic breaks.md', '---\nMin viktiga tanke\n---\nResten.'],
      ['Distant breaks.md', `---\n${'Constructed thought\n'.repeat(50)}---\nResten.`],
      ['Unclosed header.md', '---\ntitle: Constructed\n# Still source\n'],
    ]) {
      await writeFile(join(f.location, 'Eget material', name), content);
      const listed = await call(client, 'workspace_tree_sek', { depth: 3 });
      const entry = listed.entries.find(entry => entry.name === name);
      const read = await call(client, 'file_read_sek', { ref: entry.ref });
      assert.equal(read.content, content); assert.equal(Object.hasOwn(read, 'body'), false);
      assert.equal(read.personView.document?.field, route === 'shell' ? '/content' : undefined);
      assert.equal(read.personView.document?.view, route === 'shell' ? 'rendered' : undefined);
    }
    if (route === 'shell') {
      const changed = (await readFile(join(f.location, saved.folder, saved.name), 'utf8')).replace('# Constructed text', '# Changed text');
      await writeFile(join(f.location, saved.folder, saved.name), changed);
      const unverified = await call(client, 'own_work_read', { target: saved.target });
      assert.equal(unverified.document.content, changed);
      assert.equal(Object.hasOwn(unverified.document, 'body'), false);
      assert.equal(unverified.personView.document.field, '/document/content');
    }
    const inbox = described?.components.find(component => component.kind === 'inbox') ?? { addTarget: workspaceReadRef('Osorterat') };
    const imported = await call(client, 'material_add_sek', { operationId: randomUUID(), under: inbox.addTarget, name: 'Constructed.txt', mediaType: 'text/plain', content: Buffer.from('Constructed bytes.').toString('base64') });
    assert.equal(imported.savedText.en, `Saved: ${imported.receipt.name}.`);
    assert.equal(imported.personView.firstSentence, '/savedText');
    await mkdir(join(f.location, 'Constructed empty'));
    const folders = await call(client, 'workspace_tree_sek');
    const emptyFolder = folders.entries.find(entry => entry.name === 'Constructed empty');
    const empty = await call(client, 'workspace_tree_sek', { under: emptyFolder.ref });
    if (route === 'shell') await declarationEvidence(t, described, document, partial, empty);
  });
  test(`real stdio ${route}: unbound view supplies its exact sentence and truthful setup actions`, async t => {
    const f = await provision(t, false), { client, questions } = await connect(t, f, ['--route', route]);
    if (route === 'shell') {
      const reply = await call(client, 'describe_workspace_sek');
      assert.deepEqual(reply.personTexts.workspaceNotSetUp, { sv: 'Din studiemapp har inte satts upp ännu. Sätt upp den i din AI-app.', en: 'Your study folder is not set up yet. Set it up in your AI app.' });
      assert.deepEqual(reply.personView, { textFields: ['/personTexts/workspaceNotSetUp'], firstSentence: '/personTexts/workspaceNotSetUp', initialView: 'generic' });
      assert.equal(reply.workspace, null);
    } else {
      const start = await call(client, 'sekundanten_start');
      assert.equal(start.workspaceRef, null); assert.equal(start.folder.binding, 'unbound');
      assert.equal(start.tools.init_workspace_sek, 'available');
      t.diagnostic('No describe person-view declaration is available on the local client route.');
    }
    const tools = (await client.listTools()).tools.map(tool => tool.name);
    assert.equal(tools.includes('init_workspace_sek'), route === 'client');
    assert.equal(questions(), 0);
  });
}

for (const route of ['client', 'shell']) for (const mode of ['local', 'box']) {
  test(`real stdio ${mode}/${route}: declared folder opening, continuation and scoped empty text`, async t => {
    const f = await provision(t), folder = join(f.location, 'Fabricated browsing');
    await mkdir(join(folder, 'Empty'), { recursive: true });
    await mkdir(join(folder, 'Withheld'));
    await mkdir(join(folder, 'Withheld', '.journal'));
    await writeFile(join(folder, 'Withheld', '.journal', 'fabricated.json'), '{}');
    for (const name of ['a.txt', 'b.txt', 'c.txt']) await writeFile(join(folder, name), `Fabricated ${name}.\n`);
    const { client } = await connect(t, f, ['--route', route, '--mode', mode]);
    const tools = (await client.listTools()).tools, ajv = new Ajv();
    const baseNotice = 'Det här är en testversion av Sekundanten. Den kan ändras och innehålla fel.';
    const fileNotice = 'Om AI:n inte har hela filen oförändrad lägger du den själv i Osorterat.';
    const notice = mode === 'box' || route === 'shell' ? baseNotice : `${baseNotice} ${fileNotice}`;
    const hasDescribe = mode === 'box' || route === 'shell';
    const described = await call(client, hasDescribe ? 'describe_workspace_sek' : 'sekundanten_start');
    assert.equal(described.notice, notice);
    if (hasDescribe) {
      assert.equal(described.serviceMode, 'ordinary');
      assert.equal(described.declareAmendment, '0.0.19');
    } else assert.equal(tools.some(tool => tool.name === 'describe_workspace_sek'), false);
    assert.ok(client.getInstructions().includes(`test-version notice returned by ${hasDescribe ? 'describe_workspace_sek' : 'sekundanten_start'} once at the start, in their announced language`));
    assert.equal(client.getInstructions().includes(fileNotice), false);
    if (mode === 'local') assert.match(tools.find(tool => tool.name === 'material_add_sek').description,
      /Never retype or re-encode a file yourself/);
    const before = await snapshotWithoutCallLog(f.location);
    const invoke = async action => {
      assert.equal(action.kind, 'read');
      for (const language of ['sv', 'en']) assert.ok(action.label[language]?.trim());
      assert.deepEqual(action.inputSchema, tools.find(tool => tool.name === action.tool)?.inputSchema);
      assert.equal(action.inputSchema.$schema, 'http://json-schema.org/draft-07/schema#');
      const checkSchema = schema => {
        for (const key of ['$ref', 'allOf', 'anyOf', 'oneOf', 'not', 'if', 'then', 'else']) assert.equal(Object.hasOwn(schema, key), false);
        for (const child of Object.values(schema.properties ?? {})) checkSchema(child);
      };
      checkSchema(action.inputSchema);
      assert.equal(ajv.compile(action.inputSchema)(action.args), true);
      return call(client, action.tool, action.args);
    };
    const root = await call(client, 'workspace_tree_sek');
    assert.equal(root.ok, true, JSON.stringify(root));
    for (const entry of root.entries) {
      assert.equal(entry.actions.length, 1);
      const action = entry.actions[0];
      if (entry.kind === 'folder') {
        assert.equal(action.tool, 'workspace_tree_sek');
        assert.deepEqual(action.args, { scope: 'scope:workspace', under: entry.ref });
      } else assert.deepEqual(action.args, { ref: entry.ref });
    }
    const selected = root.entries.find(entry => entry.name === 'Fabricated browsing');
    const rootPage = await call(client, 'workspace_tree_sek', { limit: 1 });
    assert.deepEqual(rootPage.actions[0].args, { limit: 1, cursor: rootPage.nextCursor });
    assert.equal((await invoke(rootPage.actions[0])).ok, true);
    const opened = await invoke(selected.actions[0]);
    assert.equal(opened.ok, true); assert.equal(opened.under, selected.ref);
    assert.deepEqual(opened.entries.map(entry => entry.name), ['Empty', 'Withheld', 'a.txt', 'b.txt', 'c.txt']);
    assert.equal(Object.hasOwn(opened, 'emptyText'), false);
    for (const entry of opened.entries) {
      const read = await invoke(entry.actions[0]);
      assert.equal(read.ok, true);
      if (entry.name === 'Empty') {
        assert.deepEqual(read.entries, []); assert.equal(read.nextCursor, null); assert.equal(read.withheld, 0);
        assert.deepEqual(read.emptyText, { sv: 'Mappen är tom.', en: 'This folder is empty.' });
      } else if (entry.name === 'Withheld') {
        assert.deepEqual(read.entries, []); assert.equal(read.withheld, 1);
        assert.equal(Object.hasOwn(read, 'emptyText'), false);
      } else assert.match(read.content, /Fabricated/);
    }
    const args = { scope: 'scope:workspace', under: selected.ref, depth: 2, limit: 2 };
    let page = await call(client, 'workspace_tree_sek', args);
    const paths = [];
    for (let count = 0; ; count++) {
      assert.ok(count < 10); assert.equal(page.ok, true);
      paths.push(...page.entries.map(entry => entry.path));
      assert.equal(Object.hasOwn(page, 'emptyText'), false);
      assert.equal(page.entries.some(entry => Object.hasOwn(entry, 'emptyText')), false);
      if (!page.nextCursor) { assert.deepEqual(page.actions, []); break; }
      assert.equal(page.actions.length, 1);
      assert.equal(page.actions[0].tool, 'workspace_tree_sek');
      assert.deepEqual(page.actions[0].args, { ...args, cursor: page.nextCursor });
      page = await invoke(page.actions[0]);
    }
    assert.equal(page.withheld, 1);
    assert.deepEqual(paths, opened.entries.map(entry => entry.path));
    const empty = opened.entries.find(entry => entry.name === 'Empty');
    await rm(join(folder, 'Empty'), { recursive: true });
    const missing = await invoke(empty.actions[0]);
    assert.equal(missing.ok, false); assert.equal(missing.code, 'NOT_FOUND');
    assert.equal(Object.hasOwn(missing, 'emptyText'), false);
    // Restore the fabricated directory before comparing material state.
    await mkdir(join(folder, 'Empty'));
    if (mode === 'box') {
      assert.deepEqual(tools.map(tool => tool.name), ['describe_workspace_sek', 'workspace_tree_sek', 'file_read_sek', 'workspace_file_sek']);
      assert.deepEqual(await snapshotWithoutCallLog(f.location), before);
    }
  });
}

for (const route of ['client', 'shell']) for (const connectionMode of ['local-stdio', 'bridged']) {
  test(`real stdio ${route}/${connectionMode}: inventory, declarations, reads, saves and caller`, { timeout: testTime(process.platform === 'win32' ? 180_000 : 60_000) }, async t => {
    const f = await provision(t), interactive = route === 'client' && connectionMode === 'local-stdio';
    // Even a consumer claiming elicitation cannot enable it on shell or bridged routes.
    const { client, questions } = await connect(t, f, ['--route', route, '--connection-mode', connectionMode, '--client-label', 'nova'], { elicitation: { form: {} } });
    const described = route === 'shell' ? await call(client, 'describe_workspace_sek') : undefined;
    if (described) {
      assert.equal(described.route, route); assert.equal(described.connectionMode, connectionMode);
      assert.equal(Object.hasOwn(described, 'gateOverride'), false); assert.deepEqual(described.gate, { running: false });
      assert.match(described.authenticationText.en, /has not verified who you are/);
      assert.match(described.authenticationText.en, /no special role/);
    }
    const tools = (await client.listTools()).tools.map(tool => tool.name);
    assert.equal(tools.includes('describe_workspace_sek'), route === 'shell');
    for (const name of setupTools) assert.equal(tools.includes(name), interactive, name);
    if (described) for (const name of setupTools) assert.equal(JSON.stringify(described).includes(name), false, name);
    const operationId = randomUUID();
    const saved = await call(client, 'own_work_create', { operationId, title: 'Fabricated route text', text: 'Constructed route content.\n' });
    assert.equal(saved.state, 'confirmed');
    assert.equal((await call(client, 'operation_lookup_sek', { operationId })).state, 'confirmed');
    const tree = await call(client, 'workspace_tree_sek', { scope: 'scope:workspace', depth: 3 });
    const entry = tree.entries.find(entry => entry.name === saved.name); assert.ok(entry);
    assert.match((await call(client, 'file_read_sek', { ref: entry.ref })).content, /Constructed route content/);
    const inbox = described?.components.find(component => component.kind === 'inbox') ?? { addTarget: workspaceReadRef('Osorterat') };
    assert.equal(tools.includes('material_add_sek'), true);
    const bytes = Buffer.from('Fabricated exact bytes.\n');
    const added = await call(client, 'material_add_sek', { operationId: randomUUID(), under: inbox.addTarget,
      name: 'fabricated.txt', mediaType: 'text/plain', content: bytes.toString('base64') });
    assert.equal(added.receipt?.outcome, 'confirmed');
    assert.equal(added.receipt.scan, 'unscanned');
    assert.deepEqual(await readFile(join(f.location, 'Osorterat', added.receipt.name)), bytes);
    if (interactive) {
      await call(client, 'init_context_sek', { workspaceRef: f.workspaceRef, operationId: '72967461-a21e-5caa-a0c5-df9830389647' });
      assert.equal(questions(), 1);
    } else {
      const refused = await client.callTool({ name: 'init_context_sek', arguments: { workspaceRef: f.workspaceRef, operationId: '72967461-a21e-5caa-a0c5-df9830389647', confirm: true } });
      assert.equal(refused.isError, true); assert.equal(questions(), 0);
    }
    await client.close();
    const rows = await readRows(join(f.location, '_system/logs/events.jsonl'));
    assert.deepEqual(rows.find(row => row.operationId === operationId).caller, { route, client: 'nova' });
    const calls = await readRows(join(f.location, '_system/logs/calls.jsonl'));
    assert.ok(calls.some(row => row.tool === 'own_work_create'));
    assert.ok(calls.every(row => row.caller.route === route && row.caller.client === 'nova'));
  });
}

test('default client route cannot be promoted by clientInfo, a label or request fields', async t => {
  const f = await provision(t), { client } = await connect(t, f, ['--client-label', 'nova']);
  const operationId = randomUUID();
  const saved = await call(client, 'own_work_create', { operationId, title: 'Fabricated route binding', text: 'Constructed route evidence.\n' });
  assert.equal(saved.receipt.caller.route, 'client');
  assert.equal((await client.listTools()).tools.some(tool => tool.name === 'describe_workspace_sek'), false);
  const reply = await client.callTool({ name: 'describe_workspace_sek', arguments: { route: 'shell', connectionMode: 'local-stdio' } });
  assert.equal(reply.isError, true);
  assert.equal((await call(client, 'operation_lookup_sek', { operationId })).receipt.caller.route, 'client');
});

for (const route of ['client', 'shell']) for (const connectionMode of ['local-stdio', 'bridged']) {
  test(`real stdio box stays read-only on ${route}/${connectionMode}`, async t => {
    const f = await provision(t), { client } = await connect(t, f, ['--mode', 'box', '--route', route, '--connection-mode', connectionMode]);
    const reply = await call(client, 'describe_workspace_sek');
    assert.equal(reply.route, route); assert.equal(reply.connectionMode, connectionMode); assert.equal(reply.readOnly, true);
    assert.deepEqual((await client.listTools()).tools.map(tool => tool.name).sort(),
      ['describe_workspace_sek', 'file_read_sek', 'workspace_file_sek', 'workspace_tree_sek']);
    assert.equal((await call(client, 'workspace_tree_sek', { scope: 'scope:workspace' })).ok, true);
  });
}

test('shell without a configured folder says so and offers no setup action', async t => {
  const f = await provision(t, false), { client } = await connect(t, f, ['--route', 'shell']);
  const reply = await call(client, 'describe_workspace_sek');
  assert.equal(reply.workspace, null);
  assert.equal(reply.message, 'Din studiemapp har inte satts upp ännu. Sätt upp den i din AI-app.');
  assert.equal(reply.personTexts.workspaceNotSetUp.en, 'Your study folder is not set up yet. Set it up in your AI app.');
  for (const tool of setupTools) assert.equal(JSON.stringify(reply).includes(tool), false);
});

for (const preset of [true, false]) test(`a root chosen by a second client process stops the running shell before reads or saves (preset: ${preset})`, { timeout: testTime(process.platform === 'win32' ? 120_000 : 20_000) }, async t => {
  const f = await provision(t, true, await chosenRootFixture(t, 'shell-later'));
  if (!preset) {
    await writeFile(join(f.state, 'allowed-root'), f.allowed);
    const at = f.args.indexOf('--workspace-parent'); f.args.splice(at, 2);
  }
  const { client: shell } = await connect(t, f, ['--route', 'shell']);
  assert.equal((await call(shell, 'describe_workspace_sek')).route, 'shell');
  const { client } = await connect(t, f);
  const proposed = await call(client, 'init_workspace_sek', { root: f.parent });
  assert.equal(proposed.code, 'NEEDS_CONFIRMATION');
  const chosen = await call(client, 'init_workspace_sek', { root: f.parent, confirm: proposed.confirmation.token });
  assert.equal(chosen.ok, true); assert.equal(chosen.rootChosen, true);
  assert.equal(await readFile(join(f.state, 'allowed-root'), 'utf8'), f.parent);
  const before = await snapshotWithoutCallLog(f.location);
  for (const [name, args] of [
    ['describe_workspace_sek', {}],
    ['workspace_tree_sek', { scope: 'scope:workspace', depth: 3 }],
    ['own_work_create', { operationId: randomUUID(), title: 'Fabricated refused save', text: 'Must never be saved.\n' }],
  ]) {
    const reply = await shell.callTool({ name, arguments: args });
    assert.equal(reply.isError, true, name);
    assert.equal(reply.structuredContent.code, 'SHELL_CREDENTIAL_INVALID');
    assert.equal(reply.structuredContent.effect, 'none');
    assert.equal(reply.structuredContent.message, sessionRefusal);
    assert.equal(reply.structuredContent.personView.firstSentence, '/message');
    assert.equal(JSON.stringify(reply).includes(f.credential), false);
  }
  await shell.close();
  assert.deepEqual(await snapshotWithoutCallLog(f.location), before);
});

for (const defect of ['removed', 'replaced', 'rewritten', 'hardlink', ...(process.platform === 'win32' ? [] : ['permissions'])]) {
  test(`running shell refuses every call after credential ${defect}, without saving`, async t => {
    const f = await provision(t), { client } = await connect(t, f, ['--route', 'shell']);
    assert.equal((await call(client, 'describe_workspace_sek')).route, 'shell');
    const before = await snapshotWithoutCallLog(f.location);
    if (defect === 'removed') await rm(f.credential);
    if (defect === 'replaced') {
      const replacement = join(f.parent, 'replacement');
      await writeFile(replacement, await readFile(f.credential), { mode: 0o600 });
      await protectCredential(replacement);
      await rename(replacement, f.credential);
    }
    if (defect === 'rewritten') await writeFile(f.credential, Buffer.alloc(32, 120));
    if (defect === 'hardlink') await link(f.credential, join(f.parent, 'linked'));
    if (defect === 'permissions') await chmod(f.credential, 0o644);
    for (const [name, args] of [
      ['describe_workspace_sek', {}], ['support_discover', {}],
      ['support_prepare', { id: 'foundation', releaseIdentity: 'a'.repeat(64) }],
      ['method_read_sek', { id: 'foundation', releaseIdentity: 'a'.repeat(64) }],
      ['workspace_tree_sek', { scope: 'scope:workspace' }],
      ['own_work_create', { operationId: randomUUID(), title: 'Fabricated invalid credential', text: 'Must never be saved.\n' }],
    ]) {
      const reply = await client.callTool({ name, arguments: args });
      assert.equal(reply.isError, true, name);
      const data = methodTools.includes(name) ? methodReply(reply) : reply.structuredContent;
      assert.deepEqual(data, { ok: false, code: 'SHELL_CREDENTIAL_INVALID',
        message: sessionRefusal, effect: 'none',
        personView: { textFields: ['/message'], firstSentence: '/message', initialView: 'generic' } });
      assert.equal(JSON.stringify(reply).includes(f.credential), false);
    }
    await client.close();
    assert.deepEqual(await snapshotWithoutCallLog(f.location), before);
  });
}

test('credential invalidity stays latched after a transient read fault with the credential unchanged',async t=>{
  const f=await provision(t),flag=join(f.parent,'credential-read-fault'),probe=join(f.parent,'credential-read-probe.mjs');
  await writeFile(probe,`
    import fs from 'node:fs/promises';
    import { existsSync } from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const original=fs.open;
    fs.open=async function(path,...args){
      if(String(path)===${JSON.stringify(f.credential)}&&existsSync(${JSON.stringify(flag)}))throw Object.assign(Error('Fabricated transient read fault'),{code:'EACCES'});
      return original.call(this,path,...args);
    };
    syncBuiltinESMExports();
  `);
  f.args.unshift('--import',pathToFileURL(probe).href);
  const {client}=await connect(t,f,['--route','shell']);
  assert.equal((await call(client,'describe_workspace_sek')).route,'shell');
  const credential=await readFile(f.credential),before=await snapshotWithoutCallLog(f.location);
  await writeFile(flag,'Fabricated transient fault');
  assert.equal((await call(client,'describe_workspace_sek')).code,'SHELL_CREDENTIAL_INVALID');
  await rm(flag);
  for(const [name,args] of [['describe_workspace_sek',{}],['own_work_create',{operationId:randomUUID(),title:'Fabricated forbidden write',text:'Must remain unsaved.\n'}]]){
    const reply=await call(client,name,args);assert.equal(reply.code,'SHELL_CREDENTIAL_INVALID');assert.equal(reply.effect,'none');
  }
  assert.deepEqual(await readFile(f.credential),credential);assert.deepEqual(await snapshotWithoutCallLog(f.location),before);
  const fresh=await connect(t,f,['--route','shell']);assert.equal((await call(fresh.client,'describe_workspace_sek')).route,'shell');
});

test('Windows shell checks the ACL once before MCP, with no PowerShell on later calls', { skip: process.platform !== 'win32' }, async t => {
  const f = await provision(t), probe = join(f.parent, 'acl-probe.mjs'), count = join(f.parent, 'acl-count');
  // Observe the real child process without replacing the ACL check or its result.
  await writeFile(probe, `
    import children from 'node:child_process';
    import { appendFileSync } from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const original = children.execFile;
    children.execFile = function (file, ...args) {
      if (file === 'powershell.exe') appendFileSync(process.env.SEK_TEST_ACL_COUNT, 'check\\n');
      return original.call(this, file, ...args);
    };
    syncBuiltinESMExports();
  `);
  f.args.unshift('--import', pathToFileURL(probe).href); f.env.SEK_TEST_ACL_COUNT = count;
  const { client } = await connect(t, f, ['--route', 'shell']);
  assert.equal(await readFile(count, 'utf8'), 'check\n');
  for (let i = 0; i < 3; i++) {
    assert.equal((await call(client, 'describe_workspace_sek')).route, 'shell');
    assert.equal((await call(client, 'workspace_tree_sek', { scope: 'scope:workspace' })).ok, true);
  }
  assert.equal(await readFile(count, 'utf8'), 'check\n');
});

async function refusedLaunch(t, f, extra = ['--route', 'shell', '--client-label', 'fabricated-reader']) {
  const child = spawn(process.execPath, [...f.args, ...extra], { cwd: process.cwd(), env: f.env, stdio: ['pipe', 'pipe', 'pipe'] });
  cleanupAfterTest(t, async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const closed = new Promise(resolve => child.once('close', resolve));
    child.kill();
    await closed;
  }, 'close');
  let stdout = '', stderr = '';
  child.stdout.on('data', bytes => { stdout += bytes; }); child.stderr.on('data', bytes => { stderr += bytes; });
  child.stdin.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fabricated', version: '1' } } }) + '\n');
  const code = await new Promise(resolve => child.on('close', resolve));
  assert.equal(code, 1); assert.equal(stdout, '');
  assert.equal(stderr.includes(f.credential), false);
  if (f.env.SEKUNDANTEN_SHELL_CREDENTIAL_FILE) assert.equal(stderr.includes(f.env.SEKUNDANTEN_SHELL_CREDENTIAL_FILE), false);
  assert.equal(stderr.includes('SECRET_SENTINEL'), false);
  return stderr;
}
for (const defect of ['absent', 'missing', 'short', 'newline-short', 'too-large', 'directory', 'symlink', 'ancestor-link', 'hardlink', 'package', 'visible', 'remembered-root', 'state', 'relative-file', ...(process.platform === 'win32' ? ['inherited-acl', 'extra-allow-rule', 'wrong-owner'] : ['permissions', 'group-read'])]) {
  test(`shell credential refuses ${defect} before MCP with fixed bilingual text`, { timeout: testTime(process.platform === 'win32' ? 120_000 : 30_000) }, async t => {
    const f = await provision(t);
    if (defect === 'absent') delete f.env.SEKUNDANTEN_SHELL_CREDENTIAL_FILE;
    if (defect === 'missing') f.env.SEKUNDANTEN_SHELL_CREDENTIAL_FILE += '-absent';
    if (defect === 'short' || defect === 'newline-short') await writeFile(f.credential, 'SECRET_SENTINEL'.padEnd(31, 'x') + (defect === 'newline-short' ? '\n' : ''));
    if (defect === 'too-large') await writeFile(f.credential, Buffer.alloc(4097, 120));
    if (defect === 'directory') f.env.SEKUNDANTEN_SHELL_CREDENTIAL_FILE = f.parent;
    if (defect === 'symlink') {
      const alias = join(f.parent, 'alias');
      try { await symlink(f.credential, alias); }
      catch (error) {
        if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
        t.skip('Windows file symlink privilege is unavailable (EPERM); enable Developer Mode or the required privilege');
        return;
      }
      f.env.SEKUNDANTEN_SHELL_CREDENTIAL_FILE = alias;
    }
    if (defect === 'ancestor-link') {
      const alias = join(f.parent, 'alias');
      try { await symlink(f.parent, alias, 'junction'); }
      catch (error) {
        if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
        t.skip('Windows symlink privilege is unavailable (EPERM); enable Developer Mode or the required privilege');
        return;
      }
      f.env.SEKUNDANTEN_SHELL_CREDENTIAL_FILE = join(alias, 'credential');
    }
    if (defect === 'hardlink') await link(f.credential, join(f.parent, 'linked'));
    if (defect === 'permissions') await chmod(f.credential, 0o644);
    if (defect === 'group-read') await chmod(f.credential, 0o640);
    if (defect === 'inherited-acl') await promisify(execFile)('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `
      $ErrorActionPreference = 'Stop'
      $acl = [System.IO.File]::GetAccessControl($env:SEKUNDANTEN_SHELL_CREDENTIAL_FILE)
      $acl.SetAccessRuleProtection($false, $true)
      [System.IO.File]::SetAccessControl($env:SEKUNDANTEN_SHELL_CREDENTIAL_FILE, $acl)
    `], { env: f.env, timeout: testTime(30000), windowsHide: true });
    if (defect === 'extra-allow-rule' || defect === 'wrong-owner') {
      try {
        await promisify(execFile)('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `
          $ErrorActionPreference = 'Stop'
          $acl = [System.IO.File]::GetAccessControl($env:SEKUNDANTEN_SHELL_CREDENTIAL_FILE)
          if ('${defect}' -eq 'extra-allow-rule') {
            $sid = New-Object System.Security.Principal.SecurityIdentifier('S-1-1-0')
            $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sid, 'Read', 'Allow')))
          } else {
            $sid = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-32-544')
            $acl.SetOwner($sid)
          }
          try { [System.IO.File]::SetAccessControl($env:SEKUNDANTEN_SHELL_CREDENTIAL_FILE, $acl) }
          catch {
            $cause = $_.Exception
            while ($null -ne $cause.InnerException) { $cause = $cause.InnerException }
            if ('${defect}' -eq 'wrong-owner' -and ($cause -is [System.UnauthorizedAccessException] -or
                $cause -is [System.Security.AccessControl.PrivilegeNotHeldException] -or $cause -is [System.Security.SecurityException] -or
                ($cause -is [System.InvalidOperationException] -and
                 $cause.Message -match '^The security identifier is not allowed to be the owner of this object\\.?$'))) { exit 77 }
            throw
          }
          $changed = [System.IO.File]::GetAccessControl($env:SEKUNDANTEN_SHELL_CREDENTIAL_FILE)
          if (-not $changed.AreAccessRulesProtected) { throw 'Fabricated credential protection was lost' }
          if ('${defect}' -eq 'wrong-owner' -and $changed.GetOwner([System.Security.Principal.SecurityIdentifier]).Value -ne $sid.Value) {
            throw 'Fabricated credential owner was not changed'
          }
          if ('${defect}' -eq 'extra-allow-rule') {
            $found = $false
            foreach ($rule in $changed.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])) {
              if ($rule.IdentityReference.Value -eq $sid.Value -and $rule.AccessControlType -eq [System.Security.AccessControl.AccessControlType]::Allow) { $found = $true }
            }
            if (-not $found) { throw 'Fabricated credential extra allow rule was not added' }
          }
        `], { env: f.env, timeout: testTime(30000), windowsHide: true });
      } catch (error) {
        if (defect !== 'wrong-owner' || error.code !== 77) throw error;
        t.diagnostic('Windows refused to set the credential owner to Administrators; the wrong-owner refusal was not exercised.');
        t.skip('Windows refused the wrong-owner fixture mutation');
        return;
      }
    }
    if (defect === 'package' || defect === 'visible') {
      let directory = f.allowed;
      if (defect === 'package') {
        directory = await mkdtemp(join(f.parent, 'package-'));
        cleanupAfterTest(t, () => rm(directory, { recursive: true, force: true }));
        // Credential admission precedes loading the method bundle or workspace layout.
        await cp(resolve('dist'), join(directory, 'dist'), { recursive: true });
        await cp(resolve('package.json'), join(directory, 'package.json'));
        await symlink(resolve('node_modules'), join(directory, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
        f.args[0] = join(directory, 'dist/index.js');
      }
      const file = join(directory, 'credential');
      await writeFile(file, credentialBytes(), { mode: 0o600 }); cleanupAfterTest(t, () => rm(file, { force: true })); f.env.SEKUNDANTEN_SHELL_CREDENTIAL_FILE = file;
    }
    if (defect === 'remembered-root') {
      await writeFile(join(f.state, 'allowed-root'), f.allowed);
      const file = join(f.allowed, 'credential'); await writeFile(file, credentialBytes(), { mode: 0o600 }); f.env.SEKUNDANTEN_SHELL_CREDENTIAL_FILE = file;
      const at = f.args.indexOf('--workspace-parent'); f.args.splice(at, 2);
    }
    if (defect === 'state') {
      const file = join(f.state, 'credential'); await writeFile(file, credentialBytes(), { mode: 0o600 }); f.env.SEKUNDANTEN_SHELL_CREDENTIAL_FILE = file;
    }
    if (defect === 'relative-file') f.env.SEKUNDANTEN_SHELL_CREDENTIAL_FILE = 'fabricated-relative-credential-file';
    const stderr = await refusedLaunch(t, f);
    assert.match(stderr, /SHELL_CREDENTIAL_INVALID/); assert.match(stderr, /Shellanslutningen/); assert.match(stderr, /The shell route/);
    assert.match(stderr, /No connection or tool inventory was opened/);
  });
}

for (const ending of ['', '\n', '\r\n']) test(`32 credential bytes excluding trailing ${JSON.stringify(ending)} serve shell`, async t => {
  const f = await provision(t, false); await writeFile(f.credential, Buffer.concat([credentialBytes(), Buffer.from(ending)]));
  const { client } = await connect(t, f, ['--route', 'shell']);
  assert.equal((await call(client, 'describe_workspace_sek')).route, 'shell');
});

for (const extra of [['--route', 'ai'], ['--route', 'teacher'], ['--route', ''], ['--connection-mode', 'unknown']]) {
  test(`invalid launch selector is refused: ${extra.join(' ')}`, async t => {
    assert.match(await refusedLaunch(t, await provision(t, false), extra), /INCOMPATIBLE_OPTIONS/);
  });
}

for (const [name, expected] of [
  [' 42 My_CLIENT / v2---', 'my-client-v2'], ['ÅÄÖ É 中文', 'unknown-client'],
  ['9--ABC---', 'abc'], ['-'.repeat(70), 'unknown-client'],
  ['A'.repeat(63) + ' / tail', 'a'.repeat(63)], ['B'.repeat(70), 'b'.repeat(64)],
  ['NOVA', 'nova'], ['', 'unknown-client'], ['K_İ_ABC', 'abc'],
]) test(`real stdio clientInfo label: ${JSON.stringify(name)}`, async t => {
  const f = await provision(t);
  const client = new Client({ name, version: '1' }); cleanupAfterTest(t, () => client.close(), 'close');
  await client.connect(new StdioClientTransport({ command: process.execPath, args: f.args, env: f.env, cwd: process.cwd(), stderr: 'pipe' }));
  const saved = await call(client, 'own_work_create', { operationId: randomUUID(), title: 'Fabricated normalisation', text: 'Fixture.\n' });
  assert.deepEqual(saved.receipt?.caller, { route: 'client', client: expected });
  await client.close();
  const rows = await readRows(join(f.location, '_system/logs/events.jsonl'));
  assert.deepEqual(rows.at(-1).caller, { route: 'client', client: expected });
});

test('two real stdio routes refuse cross-route history and retain same-route receipts after restart', { timeout: testTime(300_000) }, async t => {
  const f = await provision(t);
  const connections = {};
  for (const route of ['client', 'shell']) connections[route] = (await connect(t, f, ['--route', route, '--client-label', 'fixture-' + route])).client;
  const histories = [];
  for (const route of ['client', 'shell']) {
    const author = connections[route], stranger = connections[route === 'client' ? 'shell' : 'client'];
    const create = { operationId: randomUUID(), title: 'Fabricated ' + route, text: 'Constructed.\n' };
    const saved = await call(author, 'own_work_create', create);
    const doc = (await call(author, 'own_work_read', { target: saved.target })).document;
    const edit = { target: saved.target, operationId: randomUUID(), expectedRevision: doc.revision,
      changes: { properties: { set: { title: 'Edited ' + route } } } };
    const edited = await call(author, 'own_work_commit', edit);
    const add = { operationId: randomUUID(), under: workspaceReadRef('Osorterat'),
      name: 'fixture-' + route + '.txt', mediaType: 'text/plain', content: Buffer.from('Fixture.\n').toString('base64') };
    const added = await call(author, 'material_add_sek', add);
    const records = [];
    for (const [folder, id] of [['created', create.operationId], ['journal', edit.operationId], ['material', add.operationId]]) {
      const path = join(f.location, '_system/own-work', folder, id + '.json'); records.push([path, await readFile(path)]);
    }
    for (const [tool, args] of [
      ['operation_lookup_sek', { operationId: create.operationId }], ['own_work_create', create],
      ['operation_lookup_sek', { operationId: edit.operationId }], ['own_work_commit', edit],
      ['own_work_operation_read', { target: saved.target, operationId: edit.operationId }],
      ['own_work_operation_recover', { target: saved.target, operationId: edit.operationId }],
      ['operation_lookup_sek', { operationId: add.operationId }], ['material_add_sek', add],
    ]) {
      const reply = await call(stranger, tool, args);
      assert.equal(reply.code, 'NOT_FOUND', route + ' ' + tool); assert.equal(reply.effect, 'none');
      assert.equal(reply.receipt, undefined);
      if (tool.startsWith('own_work_') || tool === 'operation_lookup_sek') assert.match(reply.personTexts.en, /That save cannot be found/);
      if (['operation_lookup_sek', 'own_work_operation_read', 'own_work_operation_recover'].includes(tool)) {
        const unseen = await call(stranger, tool, { ...args, operationId: randomUUID() });
        assert.deepEqual(unseen, reply, 'unseen and foreign-route histories must have identical envelopes: ' + tool);
        assert.equal(JSON.stringify(unseen), JSON.stringify(reply), 'payload bytes: ' + tool);
      }
    }
    for (const [path, bytes] of records) assert.deepEqual(await readFile(path), bytes);
    histories.push({ route, create, saved, edit, edited, add, added });
  }
  for (const client of Object.values(connections)) await client.close();
  for (const history of histories) {
    const { client } = await connect(t, f, ['--route', history.route, '--client-label', 'different-connection']);
    for (const [tool, args, receipt] of [
      ['own_work_create', history.create, history.saved.receipt], ['own_work_commit', history.edit, history.edited.receipt],
      ['material_add_sek', history.add, history.added.receipt],
      ...[[history.create, history.saved], [history.edit, history.edited], [history.add, history.added]].map(([request, reply]) =>
        ['operation_lookup_sek', { operationId: request.operationId }, reply.receipt]),
    ]) assert.deepEqual((await call(client, tool, args)).receipt, receipt);
  }
});

for (const extra of [
  ['--route', 'shell'], ['--mode', 'box'], ['--mode', 'box', '--route', 'shell'],
  ...['', 'Upper', '9first', 'with_space', 'a'.repeat(65), 'é', 'a/b'].map(label => ['--client-label', label]),
  ['--client', 'stdio'],
]) test(`caller label refuses before MCP: ${JSON.stringify(extra)}`, async t => {
  assert.match(await refusedLaunch(t, await provision(t), extra), /INCOMPATIBLE_OPTIONS|START_FAILED/);
});

for (const historical of [undefined, { route: 'ai', client: 'historical-client' }, { route: 'teacher', client: 'historical-shell' }]) {
  test(`real stdio history without current route authority is refused unchanged: ${JSON.stringify(historical)}`, async t => {
    const f = await provision(t), { client: original } = await connect(t, f);
    const creation = { operationId: randomUUID(), title: 'Fabricated older save', text: 'Fixture.\n' };
    const saved = await call(original, 'own_work_create', creation);
    const commit = { target: saved.target, operationId: randomUUID(), expectedRevision: saved.revision, changes: { properties: { set: { title: 'Fabricated later title' } } } };
    await call(original, 'own_work_commit', commit);
    const imported = { operationId: randomUUID(), under: workspaceReadRef('Osorterat'),
      name: 'fabricated-old.txt', mediaType: 'text/plain', content: Buffer.from('Fixture.\n').toString('base64') };
    await call(original, 'material_add_sek', imported); await original.close();
    const records = [];
    for (const [folder, operationId] of [['created', creation.operationId], ['journal', commit.operationId], ['material', imported.operationId]]) {
      const path = join(f.location, '_system/own-work', folder, operationId + '.json'), record = JSON.parse(await readFile(path));
      if (historical) record.caller = historical; else delete record.caller;
      if (record.receipt) { if (historical) record.receipt.caller = historical; else delete record.receipt.caller; }
      const bytes = JSON.stringify(record); await writeFile(path, bytes); records.push([path, bytes]);
    }
    const { client } = await connect(t, f, ['--route', 'shell', '--client-label', 'new-reader']);
    for (const reply of [
      await call(client, 'operation_lookup_sek', { operationId: creation.operationId }),
      await call(client, 'own_work_create', creation),
      await call(client, 'operation_lookup_sek', { operationId: commit.operationId }),
      await call(client, 'own_work_operation_read', { target: saved.target, operationId: commit.operationId }),
      await call(client, 'own_work_commit', commit),
      await call(client, 'operation_lookup_sek', { operationId: imported.operationId }),
      await call(client, 'material_add_sek', imported),
    ]) {
      assert.equal(reply.code, 'NOT_FOUND'); assert.equal(reply.effect, 'none'); assert.equal(reply.receipt, undefined);
    }
    for (const [path, bytes] of records) assert.equal(await readFile(path, 'utf8'), bytes);
  });
}

for (const label of ['a', 'x'.repeat(64), 'free-label-9-']) {
  test(`a supplied valid label wins unchanged: ${label}`, async t => {
    const f = await provision(t), { client } = await connect(t, f, ['--client-label', label], {}, 'SHELL person metadata');
    const saved = await call(client, 'own_work_create', { operationId: randomUUID(), title: 'Fabricated supplied label', text: 'Fixture.\n' });
    assert.deepEqual(saved.receipt.caller, { route: 'client', client: label });
    assert.equal((await client.listTools()).tools.some(tool => tool.name === 'describe_workspace_sek'), false);
  });
}

test('init confirmation points its first sentence at both supplied languages', async t => {
  const f = await provision(t, false), { client } = await connect(t, f, ['--route', 'client']);
  const reply = await call(client, 'init_workspace_sek', { location: f.location });
  assert.equal(reply.code, 'NEEDS_CONFIRMATION');
  assert.equal(typeof reply.personTexts?.sv, 'string');
  assert.equal(typeof reply.personTexts?.en, 'string');
  assert.equal(reply.personView.firstSentence, '/personTexts');
});

test('R12 every offered action uses a real tool schema across routes, modes, scopes, components and documents', async t => {
  for (const mode of ['local', 'box']) for (const route of ['client', 'shell']) {
    const f = await provision(t), { client } = await connect(t, f, ['--route', route, '--mode', mode]);
    const tools = (await client.listTools()).tools, offered = new Map(tools.map(tool => [tool.name, tool]));
    const seen = { scope: 0, component: 0, document: 0 }, failures = [];
    const walk = (node, path = '', owner = '') => {
      if (Array.isArray(node)) { node.forEach((value, index) => walk(value, `${path}/${index}`, owner)); return; }
      if (!node || typeof node !== 'object') return;
      for (const [key, value] of Object.entries(node)) {
        if (key === 'inputSchema') continue;
        const location = `${mode}/${route}${path}/${key}`;
        if (key === 'actions' || key === 'operations') {
          assert.ok(Array.isArray(value), location);
          for (const action of value) {
            if (owner) seen[owner]++;
            const where = `${location}/${action.name}`;
            try {
              assert.equal(typeof action.name, 'string', where);
              assert.ok(['read', 'operation', 'lookup', 'replay'].includes(action.kind), where + ' kind');
              assert.ok(typeof action.label === 'string' ? action.label.length : action.label?.sv && action.label?.en, where + ' label');
              const tool = offered.get(action.tool); assert.ok(tool, where + ' tool');
              assert.equal(action.inputSchema?.type, 'object', where + ' inputSchema');
              assert.deepEqual(action.inputSchema, tool.inputSchema, where + ' schema drift');
              for (const alias of action.aliases ?? []) assert.ok(offered.has(alias), where + ' alias');
              for (const fixed of Object.keys(action.args ?? {})) assert.ok(Object.hasOwn(action.inputSchema.properties ?? {}, fixed), where + ' binding');
              if (['lookup', 'replay'].includes(action.kind)) assert.match(action.operationId, /^[0-9a-f-]{36}$/);
            } catch (error) { failures.push(error.message); }
          }
        } else walk(value, `${path}/${key}`, key === 'scopes' ? 'scope' : key === 'components' ? 'component'
          : ['documents', 'items', 'entries'].includes(key) ? 'document' : owner);
      }
    };
    const canInitialise = mode === 'local' && route === 'client';
    if (!canInitialise) walk(await call(client, 'describe_workspace_sek'));
    else assert.equal(offered.has('describe_workspace_sek'), false);
    assert.equal(offered.has('init_workspace_sek'), canInitialise);
    if (canInitialise) {
      const initialised = await call(client, 'init_workspace_sek', { location: f.location });
      assert.equal(initialised.ok, true); walk(initialised, '/init');
    }
    walk(await call(client, 'workspace_tree_sek'), '/tree');
    assert.ok(seen.scope > 0 && seen.document > 0, JSON.stringify({ mode, route, seen }));
    if (mode === 'local' && route === 'shell') assert.ok(seen.component > 0);
    else assert.equal(seen.component, 0, 'Box and the local client supply no describe component actions');
    assert.deepEqual(failures, [], `${mode}/${route}: every declared action must be usable`);
  }
});

const readerTools = ['describe_workspace_sek', 'workspace_tree_sek', 'file_read_sek', 'workspace_file_sek',
  'sekundanten_start', 'support_discover', 'support_prepare', 'method_read_sek', 'own_work_describe',
  'own_work_list', 'course_overview', 'own_work_read', 'own_work_operation_read', 'operation_lookup_sek'];
const readerWriters = ['own_work_create', 'course_folder_create', 'own_work_commit', 'own_work_operation_recover', 'material_add_sek'];
test('Reader own-work descriptions offer only reading and historical lookup', async t => {
  const { client } = await connect(t, await provision(t, false), ['--route', 'shell', '--read-only', 'true']);
  const tools = (await client.listTools()).tools;
  for (const name of ['own_work_describe', 'own_work_read', 'own_work_operation_read']) {
    const description = tools.find(tool => tool.name === name).description;
    assert.doesNotMatch(description, /\bsav(?:e|es|ing)\b|\bspara\b|own_work_create|own_work_commit/i, name);
    assert.match(description, /read|lookup/i, name);
  }
});

for (const tool of ['own_work_list', 'own_work_read']) test(`Reader ${tool} reports no editable text or properties`, async t => {
  const f = await provision(t), { client: writer } = await connect(t, f, ['--route', 'shell']);
  const saved = await call(writer, 'own_work_create', { operationId: randomUUID(), title: 'Fabricated capabilities', text: 'Fabricated editable text.\n' });
  assert.equal(saved.ok, true);
  const args = tool === 'own_work_list' ? { workspaceId: saved.target.workspaceId } : { target: saved.target };
  const ordinary = await call(writer, tool, args);
  const documents = reply => tool === 'own_work_list' ? reply.documents : [reply.document];
  assert.ok(documents(ordinary).every(document => document.editable === true));
  if (tool === 'own_work_read') assert.ok(Object.values(ordinary.document.propertyEditable).some(Boolean));
  const { client } = await connect(t, f, ['--route', 'shell', '--read-only', 'true']);
  const reply = await call(client, tool, args);
  assert.equal(reply.ok, true);
  for (const document of documents(reply)) {
    assert.equal(document.editable, false);
    assert.ok(Object.values(document.propertyEditable ?? {}).every(value => value === false));
    assert.ok((document.blocks ?? []).every(block => block.editable === false));
  }
});

for (const language of ['sv', 'en']) for (const readOnly of [true, false]) test(`${readOnly ? 'Reader' : 'ordinary'} start reports a differing recorded structure: ${language}`, async t => {
  const f = await provision(t, false);
  const config = await initConfig(process.cwd(), f.allowed, 'fixture', { stateDir: f.state });
  config.layout.folders = config.layout.folders.map(folder => folder === 'Eget material' ? 'Earlier own material' : folder);
  config.layout.components = config.layout.components.map(component => component.kind === 'own' ? { ...component, folder: 'Earlier own material' } : component);
  const proposal = await initWorkspace(config, { location: f.location });
  assert.equal((await initWorkspace(config, { location: f.location, confirm: proposal.confirmation.token })).ok, true);
  const { client } = await connect(t, f, ['--route', 'shell', '--read-only', String(readOnly)], {
    experimental: { 'nova-ps-extension': { personLanguage: language } },
  });
  const start = await call(client, 'sekundanten_start');
  assert.equal(start.folder.binding, 'bound');
  assert.equal(start.tools.own_work, 'unavailable');
  assert.equal(start.say[2], language === 'en'
    ? `Your folder is connected, but its recorded structure differs from this version. Sekundanten cannot read${readOnly ? '' : ' or save'} your material in that folder.`
    : `Din mapp är ansluten, men dess sparade struktur skiljer sig från den här versionens. Sekundanten kan inte läsa${readOnly ? '' : ' eller spara'} ditt material i den mappen.`);
});

for (const option of ['workspace', 'experiment']) test(`Reader refuses --${option} before credentials or state work`, async t => {
  const root = await temporaryDirectory(t, 'sek-reader-incompatible-');
  const env = { ...process.env, SEKUNDANTEN_STATE_DIR: join(root, 'state') };
  delete env.SEKUNDANTEN_SHELL_CREDENTIAL_FILE;
  const result = spawnSync(process.execPath, ['dist/index.js', '--route', 'shell', '--client-label', 'fixture-reader', '--read-only', 'true',
    `--${option}`, option === 'workspace' ? join(root, 'workspace') : 'reviewing-and-reworking-text'],
  { env, encoding: 'utf8', input: '', timeout: testTime(5000) });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, 'INCOMPATIBLE_OPTIONS\n');
  assert.deepEqual(await readdir(root), []);
});

for (const bound of [false, true]) test(`read-only Reader keeps exactly the read tools and Teori, bound ${bound}`, async t => {
  const f = await provision(t, bound);
  const { client } = await connect(t, f, ['--route', 'shell', '--read-only', 'true']);
  const tools = (await client.listTools()).tools;
  assert.deepEqual(tools.map(tool => tool.name).sort(), [...readerTools].sort());
  const description = await call(client, 'describe_workspace_sek');
  assert.equal(description.readOnly, true);
  assert.equal(description.mode, 'local');
  assert.equal(description.serviceMode, 'ordinary');
  assert.equal(description.capabilities.includes('material.add'), false);
  assert.equal(description.capabilities.includes('lookup'), bound);
  assert.equal(description.receiptRetention, undefined);
  const walk = node => {
    if (!node || typeof node !== 'object') return;
    assert.equal(Object.hasOwn(node, 'addTarget'), false);
    for (const action of [...node.actions ?? [], ...node.operations ?? []]) {
      assert.equal(readerWriters.includes(action.tool), false);
      assert.ok(tools.some(tool => tool.name === action.tool), action.tool);
    }
    for (const [key, value] of Object.entries(node)) if (key !== 'inputSchema') walk(value);
  };
  walk(description);
  const theory = description.components.find(component => component.label === 'Teori');
  assert.equal(theory.operations[0].tool, 'method_read_sek');
  if (bound) {
    assert.deepEqual(description.callLog.files, ['_system/logs/calls.jsonl', '_system/logs/calls.1.jsonl']);
    const own = await call(client, 'own_work_describe');
    for (const capability of ['create', 'commit', 'operationRecover']) assert.equal(own.capabilities[capability], false);
  }
  assert.match(description.description.en, /saving happens in the AI client/i);
  assert.doesNotMatch(description.dataLocationText.en, /program saves|later save|new saved text/i);
  assert.match(description.dataLocationText.en, /call log.*method-delivery log/);
  const start = await call(client, 'sekundanten_start');
  assert.doesNotMatch(start.say.join(' '), /can save|saved in|before continuing to save/i);
  const prepare = tools.find(tool => tool.name === 'support_prepare');
  assert.doesNotMatch(prepare.description, /Use own_work_create only/);
  assert.match(prepare.description, /saving happens in the AI client/i);
  if (bound) {
    const method = methodReply(await client.callTool({ name: 'method_read_sek', arguments: {
      id: 'entry', releaseIdentity: description.components.find(component => component.id === 'methods').releaseIdentity,
    } }));
    assert.equal(method.ok, true);
    assert.ok((await readRows(join(f.location, '_system/logs/delivery.jsonl'))).length > 0);
    assert.ok((await readRows(join(f.location, '_system/logs/calls.jsonl'))).length > 0);
  }
});

test('read-only Reader refuses every writer as unknown with no document, journal or lock effect', async t => {
  const f = await provision(t), { client: writer } = await connect(t, f, ['--route', 'shell']);
  const saved = await call(writer, 'own_work_create', { operationId: randomUUID(), title: 'Fabricated kept text', text: 'Fabricated content.\n' });
  assert.equal(saved.ok, true);
  const { client } = await connect(t, f, ['--route', 'shell', '--read-only', 'true']);
  const read = await call(client, 'own_work_read', { target: saved.target });
  assert.equal(read.ok, true);
  assert.ok(read.document.content.includes('Fabricated content.'));
  const listed = await call(client, 'own_work_list', { workspaceId: saved.target.workspaceId });
  assert.ok(listed.documents.some(document => document.target.objectId === saved.target.objectId));
  const before = await snapshotWithoutCallLog(f.location);
  for (const [name, args] of [
    ['own_work_create', { operationId: randomUUID(), title: 'Refused creation', text: 'Fixture.\n' }],
    ['course_folder_create', { operationId: randomUUID(), course: 'Fixture', name: 'Refused folder' }],
    ...[{ set: { title: 'Refused title' } }, { unset: ['title'] }].map(properties => ['own_work_commit', {
      target: saved.target, operationId: randomUUID(), expectedRevision: saved.revision, changes: { properties },
    }]),
    ['own_work_operation_recover', { target: saved.target, operationId: randomUUID() }],
    ['material_add_sek', { operationId: randomUUID(), under: workspaceReadRef('Osorterat'), name: 'refused.txt', mediaType: 'text/plain', content: 'Rml4dHVyZS4=' }],
    ...setupTools.map(name => [name, {}]), ['usage_export_sek', {}],
  ]) {
    const reply = await client.callTool({ name, arguments: args });
    assert.equal(reply.isError, true, name);
    assert.match(reply.content[0].text, /not found|unknown tool/i, name);
    assert.deepEqual(await snapshotWithoutCallLog(f.location), before, name);
  }
  const unseen = randomUUID();
  assert.equal((await call(client, 'operation_lookup_sek', { operationId: unseen })).code, 'NOT_FOUND');
  assert.equal((await call(client, 'own_work_operation_read', { target: saved.target, operationId: unseen })).code, 'NOT_FOUND');
});

for (const tool of ['workspace_tree_sek', 'file_read_sek', 'workspace_file_sek', 'own_work_list', 'own_work_read']) for (const readOnly of [true, false]) {
  test(`${readOnly ? 'read-only' : 'ordinary'} ${tool} ${readOnly ? 'preserves' : 'cleans'} a publication pair`, async t => {
    const f = await provision(t), { client: writer } = await connect(t, f, ['--route', 'shell']);
    const saved = await call(writer, 'own_work_create', { operationId: randomUUID(), title: 'Fabricated publication pair', text: 'Fabricated bytes.\n' });
    await writer.close();
    const directory = join(f.location, 'Eget material'), name = (await readdir(directory)).find(name => name.endsWith('.md'));
    const path = join(directory, name), temporary = join(directory, publicationName(name, randomUUID()));
    await link(path, temporary);
    const lock = join(f.location, '_system/own-work/journal/workspace.lock'), beforeLock = await stat(lock);
    const { client } = await connect(t, f, ['--route', 'shell', '--read-only', String(readOnly)]);
    const before = await snapshotWithoutCallLog(f.location);
    const args = tool === 'workspace_tree_sek' ? { under: workspaceReadRef('Eget material') }
      : tool === 'own_work_list' ? { workspaceId: saved.target.workspaceId }
      : tool === 'own_work_read' ? { target: saved.target } : { ref: workspaceReadRef('Eget material/' + name) };
    const reply = await call(client, tool, args);
    if (readOnly && ['file_read_sek', 'workspace_file_sek', 'own_work_read'].includes(tool)) {
      assert.equal(reply.code, 'NOT_FOUND');
      assert.equal(reply.effect, 'none');
    } else {
      assert.equal(reply.ok, true, JSON.stringify(reply));
      const entries = tool === 'own_work_list' ? reply.documents : reply.entries;
      if (readOnly) assert.equal(entries.some(entry => entry.name === name), false);
      else if (tool === 'own_work_list' || tool === 'workspace_tree_sek') assert.ok(entries.some(entry => entry.name === name));
    }
    if (!readOnly) {
      assert.equal((await stat(path)).nlink, 1);
      await assert.rejects(stat(temporary), { code: 'ENOENT' });
      return;
    }
    assert.equal((await stat(path)).nlink, 2);
    assert.equal((await stat(temporary)).nlink, 2);
    const afterLock = await stat(lock);
    for (const field of ['ino', 'size', 'mtimeMs', 'ctimeMs']) assert.equal(afterLock[field], beforeLock[field], field);
    assert.deepEqual(await snapshotWithoutCallLog(f.location), before);
  });
}

for (const tool of ['own_work_operation_read', 'operation_lookup_sek']) test(`Reader ${tool} withholds a publication pair without changing history or its writer lock`, async t => {
  const f = await provision(t), { client: writer } = await connect(t, f, ['--route', 'shell']);
  const saved = await call(writer, 'own_work_create', { operationId: randomUUID(), title: 'Fabricated history pair', text: 'Fabricated bytes.\n' });
  const operationId = randomUUID();
  assert.equal((await call(writer, 'own_work_commit', { target: saved.target, operationId, expectedRevision: saved.revision,
    changes: { properties: { set: { title: 'Fabricated updated title' } } } })).state, 'confirmed');
  await writer.close();
  const path = join(f.location, 'Eget material', saved.name), temporary = join(f.location, 'Eget material', publicationName(saved.name, randomUUID()));
  await link(path, temporary);
  const lock = join(f.location, '_system/own-work/journal/workspace.lock'), beforeLock = await stat(lock);
  const { client } = await connect(t, f, ['--route', 'shell', '--read-only', 'true']);
  const before = await snapshotWithoutCallLog(f.location);
  const args = { operationId, ...(tool === 'own_work_operation_read' ? { target: saved.target } : {}) };
  const reply = await call(client, tool, args);
  assert.equal(reply.code, 'NOT_FOUND', JSON.stringify(reply));
  assert.equal(reply.effect, 'none');
  assert.deepEqual(await snapshotWithoutCallLog(f.location), before);
  const afterLock = await stat(lock);
  for (const field of ['ino', 'size', 'mtimeMs', 'ctimeMs']) assert.equal(afterLock[field], beforeLock[field], field);
  await rm(temporary);
  assert.equal((await call(client, tool, args)).state, 'confirmed');
});

for (const value of ['', 'TRUE', 'yes', '1']) test(`invalid --read-only ${JSON.stringify(value)} refuses strictly`, async t => {
  assert.match(await refusedLaunch(t, await provision(t, false), ['--read-only', value]), /INCOMPATIBLE_OPTIONS/);
});
for (const extra of [['--route', 'client'], ['--route', 'shell', '--mode', 'box']]) {
  test(`read-only refuses incompatible launch ${extra.join(' ')}`, async t => {
    assert.match(await refusedLaunch(t, await provision(t, false), ['--read-only', 'true', ...extra]), /INCOMPATIBLE_OPTIONS/);
  });
}

test('explicit read-only false preserves the ordinary writable shell', async t => {
  const f = await provision(t), { client } = await connect(t, f, ['--route', 'shell', '--read-only', 'false']);
  const tools = (await client.listTools()).tools.map(tool => tool.name);
  for (const name of readerWriters) assert.ok(tools.includes(name), name);
  assert.equal((await call(client, 'describe_workspace_sek')).readOnly, false);
});
