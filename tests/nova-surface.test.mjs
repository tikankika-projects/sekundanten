import { expectedActionForm } from './field-labels.mjs';
import { boxStorage } from '../dist/notes-texts.js';
import { testTime } from './time.mjs';
import { cleanupAfterTest } from './helpers.mjs';
import { z } from 'zod';
import { methodInput, workspaceTreeToolInput, workspaceFileToolInput } from '../dist/shell-declarations.js';
import { checkoutDiagnostics, credentialEnvironment, methodReply, methodTools, keepsNfdName, chosenRootFixture } from './helpers.mjs';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { test } from 'node:test';
import { mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { WorkspaceRead, workspaceReadRef } from '../dist/workspace-read.js';
import { logFixture } from './log-fixture.mjs';
import { Workspace } from '../dist/workspace.js';
import { WorkspaceInit } from '../dist/init-workspace.js';
import { registerNovaSurface } from '../dist/nova-surface.js';

const connectionKinds = new WeakMap();
async function fixture(t) {
  const clients = [];
  cleanupAfterTest(t, () => Promise.all(clients.map(sdk => sdk.close())), 'close');
  const root = await chosenRootFixture(t, 'nova');
  const logs = await checkoutDiagnostics(t, 'nova-surface'), credential = await credentialEnvironment(t);
  const allowed = join(root, 'allowed');
  await mkdir(allowed);
  async function connect(mode = 'local', elicitation, permitted, preload, route = 'client', readOnly = false) {
    const sdk = new Client({ name: 'nova-surface-proof', version: '1' },
      elicitation ? { capabilities: { elicitation: { form: {} } } } : undefined);
    if (elicitation) sdk.setRequestHandler(ElicitRequestSchema, elicitation);
    clients.push(sdk);
    await sdk.connect(new StdioClientTransport({ command: process.execPath,
      args: [...(preload ? ['--import', pathToFileURL(preload).href] : []), resolve('dist/index.js'), '--bundle', resolve('method-manifest.json'), '--mode', mode, '--client-label', 'fixture-surface',
        '--log-dir', logs, '--route', route, ...(readOnly ? ['--read-only', 'true'] : []),
        ...(permitted ? ['--workspace-parent', permitted] : [])],
      env: { ...process.env, ...credential, SEKUNDANTEN_STATE_DIR: join(root, 'state') }, cwd: process.cwd(), stderr: 'pipe' }));
    connectionKinds.set(sdk, { mode, route });
    return sdk;
  }
  return { root, allowed, connect };
}
const call = async (sdk, name, args = {}) => {
  const reply = await sdk.callTool({ name, arguments: args });
  return methodTools.includes(name) ? methodReply(reply) : reply.structuredContent;
};

for (const mode of ['local', 'box']) test(`shell ${mode} file views retain text and binary bytes with whole-file revisions`, async t => {
  const f = await fixture(t), local = await f.connect();
  await yes(local, { root: f.allowed });
  const created = await yes(local, { location: join(f.allowed, 'Selected') });
  const shell = await f.connect(mode, undefined, undefined, undefined, 'shell');
  const client = mode === 'local' ? local : await f.connect(mode);
  for (const [name, bytes, format] of [
    ['empty.txt', Buffer.alloc(0), 'text'],
    ['plain.txt', Buffer.from('\ufeffFabricated <script>inert</script>\r\n'), 'text'],
    ['plain.json', Buffer.from('{"fabricated":true}\r\n'), 'text'],
    ['ordinary.md', Buffer.from('# Fabricated\n![Inert](https://invalid.example/image)\n'), 'markdown'],
    ['opaque.bin', Buffer.from([0, 0xff, 0x41]), 'application/octet-stream'],
    ['invalid.txt', Buffer.from([0xff, 0xfe, 0x41]), 'text/plain'],
    ['inert.svg', Buffer.from('<svg onload="inert"/>'), 'text/plain'],
    ['inert.html', Buffer.from('<script>inert</script>'), 'text/plain'],
  ]) {
    await writeFile(join(created.workspace.path, name), bytes);
    const ref = workspaceReadRef(name), revision = createHash('sha256').update(bytes).digest('hex');
    for (const tool of ['file_read_sek', 'workspace_file_sek']) {
      const read = await call(shell, tool, { ref });
      assert.equal(read.ok, true);
      assert.equal(read.revision, revision); assert.equal(read.sha256, revision);
      assert.equal(read.format, format);
      assert.equal(read.personView.initialView, 'document');
      const handOff = mode === 'box' ? { handOff: { action: 'ai-request.add', textInput: 'text' } } : {};
      if (['text', 'markdown'].includes(format)) {
        assert.deepEqual(read.personView.document, { field: '/content', format, view: format === 'markdown' ? 'rendered' : 'source', ...handOff });
        assert.equal(read.content, bytes.toString('utf8').replace(/^\ufeff/, ''));
      } else {
        assert.deepEqual(read.personView.document, { propertiesField: '/properties', ...handOff });
        assert.deepEqual(read.properties, [
          { label: { sv: 'Filnamn', en: 'File name' }, value: name },
          { label: { sv: 'Filtyp', en: 'File type' }, value: read.mediaType },
          { label: { sv: 'Storlek', en: 'Size' }, value: bytes.length, type: 'number' },
        ]);
        assert.equal(read.content, read.encoding === 'base64' ? bytes.toString('base64') : bytes.toString('utf8'));
      }
      const ordinary = await call(client, tool, { ref });
      assert.equal(ordinary.revision, revision);
      assert.equal(Object.hasOwn(ordinary.personView, 'document'), false);
      const range = { offset: 0, length: Math.min(1, bytes.length) };
      const partial = await call(shell, tool, { ref, range });
      assert.equal(partial.revision, revision); assert.deepEqual(partial.range, range);
      assert.equal(partial.personView.initialView, 'document');
      if (bytes.length > 1) {
        assert.equal(partial.personView.firstSentence, '/rangeNotice');
        assert.match(partial.rangeNotice.en, /Only part of the file is shown/);
        assert.ok(partial.rangeNotice.sv.length > 0);
      }
      assert.equal(Object.hasOwn(partial, 'body'), false);
    }
    assert.deepEqual(await readFile(join(created.workspace.path, name)), bytes);
  }
  const large = Buffer.alloc(16 * 1024 * 1024, 0x61), name = 'large.txt';
  await writeFile(join(created.workspace.path, name), large);
  const revision = createHash('sha256').update(large).digest('hex');
  for (const tool of ['file_read_sek', 'workspace_file_sek']) {
    const partial = await call(shell, tool, { ref: workspaceReadRef(name), range: { offset: 1, length: 2 } });
    assert.equal(partial.revision, revision); assert.equal(partial.content, 'aa');
  }
  await writeFile(join(created.workspace.path, name), Buffer.concat([large, Buffer.from('b')]));
  const unavailable = await call(shell, 'file_read_sek', { ref: workspaceReadRef(name), range: { offset: 0, length: 1 } });
  assert.equal(unavailable.revision, null);
  assert.equal(unavailable.revisionUnavailable.reason, 'HASH_LIMIT');
  assert.equal(unavailable.personView.firstSentence, mode === 'box' ? '/handOffUnavailable/personTexts' : '/revisionUnavailable/personTexts');
  assert.ok(unavailable.revisionUnavailable.personTexts.en);
  assert.equal(Object.hasOwn(unavailable.personView, 'document'), false);
});
async function observedWorkspace(sdk) {
  const kind = connectionKinds.get(sdk);
  return kind.mode === 'box' || kind.route === 'shell'
    ? (await call(sdk, 'describe_workspace_sek')).workspace
    : (await call(sdk, 'sekundanten_start')).workspaceRef;
}
async function yes(sdk, args) {
  const asked = await call(sdk, 'init_workspace_sek', args);
  assert.equal(asked.code, 'NEEDS_CONFIRMATION');
  return call(sdk, 'init_workspace_sek', { ...args, confirm: asked.confirmation.token });
}

test('one native local session chooses root and workspace; the read-only box follows pointer changes', async t => {
  const f = await fixture(t), local = await f.connect();
  assert.ok((await local.listTools()).tools.some(tool => tool.name === 'course_overview'));
  for (const tool of (await local.listTools()).tools) {
    for (const hint of ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'])
      assert.equal(typeof tool.annotations?.[hint], 'boolean', `${tool.name}.${hint}`);
    assert.equal(tool.annotations.openWorldHint, false, tool.name);
    assert.equal(tool.annotations.destructiveHint, ['own_work_commit', 'usage_export_sek', 'ai_request_done_sek', 'ai_request_drop_sek'].includes(tool.name), tool.name);
    if (['own_work_create', 'memo_add_sek'].includes(tool.name)) assert.match(tool.description, /Never replaces an existing file\./);
    const delivery = ['support_discover', 'support_prepare', 'method_read_sek'].includes(tool.name);
    const writes = ['init_workspace_sek', 'upgrade_workspace_sek', 'init_context_sek', 'init_course', 'material_add_sek',
      'own_work_create', 'course_folder_create', 'own_work_commit', 'own_work_operation_recover', 'usage_export_sek', 'memo_add_sek', 'ai_request_done_sek', 'ai_request_drop_sek', 'operation_lookup_sek'].includes(tool.name);
    assert.equal(tool.annotations.readOnlyHint, !delivery && !writes, tool.name);
    assert.equal(tool.annotations.idempotentHint, !delivery && tool.name !== 'usage_export_sek', tool.name);
  }
  const observer = await f.connect('local', undefined, undefined, undefined, 'shell');
  for (const name of ['usage_export_sek', 'usage_log_status_sek']) {
    assert.equal((await local.listTools()).tools.some(tool => tool.name === name), true);
    assert.equal((await observer.listTools()).tools.some(tool => tool.name === name), false);
  }
  const before = await call(observer, 'describe_workspace_sek');
  const clientBefore = await call(local, 'sekundanten_start');
  assert.ok(before.importedMedia.inert.includes('application/xml'));
  assert.equal(before.workspace, null);
  assert.equal(before.components.length, 7);
  // Before setup the context component is declared with the runner's judgement: nothing started.
  const context = await call(local, 'init_context_sek', { workspaceRef: 'workspace:none', operationId: randomUUID() });
  assert.deepEqual(before.components.find(component => component.kind === 'context').completeness, context.completeness);
  assert.deepEqual(context.completeness, { state: 'not_started', missing: ['document:context', 'document:statement', 'approved:statement'] });
  assert.equal(context.guide[0].actionName, 'support_prepare');
  assert.equal(context.actions[0].tool, 'support_prepare');
  assert.equal((await call(local, 'init_workspace_sek')).code, 'ROOT_REQUIRED');
  assert.equal((await call(local, 'init_workspace_sek', { root: f.allowed, confirm: true })).code, 'CONFIRMATION_TOKEN_REQUIRED');
  assert.equal((await yes(local, { root: f.allowed })).rootChosen, true);
  const proposed = await call(local, 'init_workspace_sek');
  const created = await call(local, 'init_workspace_sek', { location: proposed.proposal.path, confirm: proposed.confirmation.token });
  assert.equal(created.confirmedBy, 'token');
  assert.equal(before.contractVersion, created.contractVersion);
  const described = await call(observer, 'describe_workspace_sek');
  assert.equal(described.workspace, created.workspace.ref);
  assert.deepEqual(described.scopes, [...created.scopes.map(scope => ({ ...scope, label: { sv: 'Studiemappen', en: 'Study folder' }, operations: scope.operations.filter(operation => !['init_workspace_sek', 'upgrade_workspace_sek', 'init_context_sek', 'init_course'].includes(operation.name)), listing: described.scopes[0].listing, actions: [] })), { ref: 'scope:methods', kind: 'methods', label: { sv: 'Teori', en: 'Theory' },
    operations: [{ name: 'method.read', kind: 'operation', label: { sv: 'Läs', en: 'Read' }, tool: 'method_read_sek', ...expectedActionForm(z.toJSONSchema(methodInput, { target: 'draft-7', io: 'input' }), 'method_read_sek') }] }]);
  assert.equal(created.instance, clientBefore.instance);
  assert.equal((await call(local, 'support_discover')).instance, clientBefore.instance);
  assert.equal((await call(local, 'own_work_describe')).instance, clientBefore.instance);
  const box = await f.connect('box');
  for (const tool of (await box.listTools()).tools)
    assert.deepEqual(tool.annotations, { readOnlyHint: ![...methodTools, 'ai_request_done_sek', 'ai_request_drop_sek', 'operation_lookup_sek'].includes(tool.name), destructiveHint: ['ai_request_done_sek', 'ai_request_drop_sek'].includes(tool.name), idempotentHint: !methodTools.includes(tool.name), openWorldHint: false });
  assert.deepEqual((await box.listTools()).tools.map(tool => tool.name), [...methodTools, 'ai_request_done_sek', 'ai_request_drop_sek', 'memos_read_sek', 'ai_requests_read_sek', 'next_step_sek', 'describe_workspace_sek', 'operation_lookup_sek', 'workspace_tree_sek', 'file_read_sek', 'workspace_file_sek']);
  const boxDescription = await call(box, 'describe_workspace_sek');
  assert.equal(boxDescription.readOnly, false);
  assert.equal(boxDescription.cleanupAmendment, described.cleanupAmendment);
  const boxPersonTexts = structuredClone(described.personTexts);
  for (const code of ['USAGE_CHOICE_EXPIRED', 'USAGE_LOG_STOPPED', 'USAGE_REMOVAL_UNCONFIRMED', 'USAGE_UNAVAILABLE'])
    delete boxPersonTexts.codes[code];
  assert.deepEqual(boxDescription.personTexts, boxPersonTexts);
  assert.ok(!Object.keys(boxDescription.personTexts.codes).some(code => code.startsWith('USAGE_')));
  for (const description of [before, described, boxDescription]) {
    assert.equal(description.language, 'sv');
    assert.deepEqual(Intl.getCanonicalLocales(description.language), ['sv']);
    assert.equal(Object.hasOwn(description, 'personTextsEnglish'), false);
    for (const texts of [...Object.values(description.personTexts.codes), description.personTexts.gateNotRunning]) {
      for (const language of [description.language, 'en']) assert.equal(typeof texts[language], 'string');
    }
  }
  const refusedRead = await call(local, 'file_read_sek', { ref: 'fabricated-invalid-ref' });
  assert.equal(refusedRead.message, described.personTexts.codes[refusedRead.code][described.language]);
  assert.deepEqual(refusedRead.personTexts, described.personTexts.codes[refusedRead.code]);
  assert.equal(Object.hasOwn(boxDescription, 'runProfile'), false);
  assert.equal(boxDescription.route, 'client');
  assert.equal(described.route, 'shell');
  assert.equal(boxDescription.workspace, created.workspace.ref);
  assert.notEqual(boxDescription.instance, before.instance);
  assert.equal(boxDescription.scopes[0].operations.some(operation => operation.name === 'init_workspace_sek'), false);
  const marker = await readFile(join(created.workspace.path, '.sekundanten.json'));
  const stateNames = (await readdir(join(f.root, 'state'))).sort();
  const listed = await call(box, 'workspace_tree_sek', { depth: 2 });
  assert.equal(listed.ok, true);
  assert.equal(listed.withheld, 3);
  const text = listed.entries.find(entry => entry.path === 'mallar/foundation.md');
  const read = await call(box, 'file_read_sek', { ref: text.ref });
  assert.deepEqual(await call(box, 'workspace_file_sek', { ref: text.ref }), read);
  assert.equal(read.ok, true);
  assert.equal(JSON.stringify({ boxDescription, listed, read }).includes(f.root), false);
  assert.deepEqual(await readFile(join(created.workspace.path, '.sekundanten.json')), marker);
  assert.deepEqual((await readdir(join(f.root, 'state'))).sort(), stateNames);
  const other = await yes(local, { location: join(f.allowed, 'Other') });
  await writeFile(join(other.workspace.path, 'note.md'), 'Fabricated content.');
  assert.equal((await call(box, 'describe_workspace_sek')).workspace, other.workspace.ref);
  assert.equal((await call(observer, 'describe_workspace_sek')).workspace, other.workspace.ref);
  await rm(join(other.workspace.path, 'kurser'), { recursive: true });
  assert.equal((await call(local, 'sekundanten_start')).folder.binding, 'bound-degraded');
  const degraded = await call(observer, 'describe_workspace_sek');
  assert.equal(degraded.ok, false);
  assert.equal(degraded.code, 'PARTIAL');
  assert.equal(degraded.effect, 'none');
  assert.equal(degraded.workspace, other.workspace.ref);
  const remaining = await call(box, 'workspace_file_sek', { ref: workspaceReadRef('note.md') });
  assert.equal(remaining.content, 'Fabricated content.');
  assert.equal((await call(box, 'workspace_file_sek', { ref: workspaceReadRef('_system/private.md') })).code, 'NOT_FOUND');
});

test('POSIX pointer refresh preserves the unsupported-drive code and fixed text', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t), preload = join(f.root, 'unsupported-pointer.mjs');
  await writeFile(preload, `import { WorkspaceInit } from ${JSON.stringify(pathToFileURL(resolve('dist/init-workspace.js')).href)};
import { driveUnsupported } from ${JSON.stringify(pathToFileURL(resolve('dist/person-texts.js')).href)};
WorkspaceInit.prototype.readPointer = async () => ({ ok: false, code: 'DRIVE_UNSUPPORTED', message: driveUnsupported.sv });
`);
  const sdk = await f.connect('box', undefined, f.allowed, preload);
  for (const [name, args] of [['describe_workspace_sek', {}], ['workspace_tree_sek', {}], ['file_read_sek', { ref: workspaceReadRef('note.txt') }]]) {
    const reply = await call(sdk, name, args);
    assert.equal(reply.ok, false); assert.equal(reply.code, 'DRIVE_UNSUPPORTED');
    assert.equal(name === 'describe_workspace_sek' ? reply.message.sv : reply.message, 'Den här typen av enhet stöds inte. Välj en mapp på datorns egen disk.');
    if (name === 'describe_workspace_sek') {
      assert.equal(reply.personView.firstSentence, '/message');
      assert.equal(reply.message.en, "This kind of drive is not supported. Choose a folder on the computer's own disk.");
    }
  }
});

// Exercise both host modes through the registered native handlers, with fabricated bytes only.
async function readSurface(t, mode, methods) {
  const f = await fixture(t), actions = new Map(), definitions = new Map();
  const binding = { path: f.allowed, ref: 'workspace:fabricated-r9' };
  registerNovaSurface({ registerTool(name, definition, action) { actions.set(name, action); definitions.set(name, definition); } },
    { name: 'sekundanten', version: '1', build: 'a'.repeat(64) }, 'instance:fabricated-r9', {
      check: { boundPath: binding.path, check: async () => ({ binding: 'bound', ref: binding.ref }), readBinding: async () => binding },
      init: { config: { mode, layout: { components: [] } }, inspectLayout: async () => [], inspectionComponents: async () => [] },
    }, true, undefined, methods, undefined, { route: mode === 'box' ? 'client' : 'shell', connectionMode: 'local-stdio' });
  const invoke = async (name, input = {}) => {
    assert.ok(actions.has(name), `Native tool ${name} is served in ${mode} mode.`);
    return (await actions.get(name)(input)).structuredContent;
  };
  const put = (path, text = 'Fabricated R9 bytes.\r\n') => writeFile(join(f.allowed, path), text);
  return { ...f, actions, definitions, invoke, put };
}

for (const mode of ['local', 'box']) {
  test(`methods declaration in ${mode} mode follows the supplied catalogue`, async t => {
    const methods = { releaseIdentity: 'a'.repeat(64), methodItems: () => [] };
    const f = await readSurface(t, mode, methods);
    const described = await f.invoke('describe_workspace_sek');
    assert.deepEqual(described.components, [{ kind: 'methods', id: 'methods', label: 'Teori',
      scope: { ref: 'scope:methods', kind: 'methods' },
      operations: [{ name: 'method.read', kind: 'operation', label: { sv: 'Läs', en: 'Read' }, tool: 'method_read_sek', ...expectedActionForm(z.toJSONSchema(methodInput, { target: 'draft-7', io: 'input' }), 'method_read_sek') }],
      state: 'available', stateLabel: { sv: 'Metodstödet är tillgängligt', en: 'Method support is available' },
      presentation: ['list'], listing: { order: null }, releaseIdentity: methods.releaseIdentity, items: [] }]);
    assert.deepEqual(described.scopes.at(-1), { ref: 'scope:methods', kind: 'methods', label: { sv: 'Teori', en: 'Theory' },
      operations: [{ name: 'method.read', kind: 'operation', label: { sv: 'Läs', en: 'Read' }, tool: 'method_read_sek', ...expectedActionForm(z.toJSONSchema(methodInput, { target: 'draft-7', io: 'input' }), 'method_read_sek') }] });
  });

  test(`R9 ${mode}: describe keeps the basis version while every read reply names the extension`, async t => {
    const f = await readSurface(t, mode);
    await f.put('note.md');
    const described = await f.invoke('describe_workspace_sek');
    assert.equal(described.extension, '0.0.8');
    assert.equal(described.contractVersion, '0.0.4');
    for (const input of [{}, { scope: 'scope:missing' }, { depth: 0 }])
      assert.equal((await f.invoke('workspace_tree_sek', input)).contractVersion, '0.0.8');
    for (const tool of ['file_read_sek', 'workspace_file_sek'])
      for (const input of [{ ref: workspaceReadRef('note.md') }, { ref: workspaceReadRef('missing.md') }, {}])
        assert.equal((await f.invoke(tool, input)).contractVersion, '0.0.8');
  });

  test(`R9 ${mode}: the canonical native file tool is served`, async t => {
    const f = await readSurface(t, mode);
    await f.put('note.md');
    assert.equal((await f.invoke('file_read_sek', { ref: workspaceReadRef('note.md') })).content, 'Fabricated R9 bytes.\r\n');
  });

  test(`R9 ${mode}: the former name remains an identical alias`, async t => {
    const f = await readSurface(t, mode);
    await f.put('note.md');
    for (const input of [{ ref: workspaceReadRef('note.md') }, { ref: workspaceReadRef('note.md'), range: { offset: 2, length: 4 } },
      { ref: workspaceReadRef('missing.md') }, { ref: workspaceReadRef('_system/private.md') }, { path: 'note.md' },
      { ref: workspaceReadRef('note.md'), range: { offset: -1, length: 1 } }]) {
      assert.deepEqual(await f.invoke('workspace_file_sek', input), await f.invoke('file_read_sek', input));
    }
  });

  test(`R9 ${mode}: each read scope declares native tools and the served alias`, async t => {
    const f = await readSurface(t, mode), described = await f.invoke('describe_workspace_sek');
    const scopes = described.scopes.filter(scope => scope.operations.some(operation => operation.name === 'tree.list'));
    assert.equal(scopes.length, 1);
    for (const scope of scopes) {
      assert.deepEqual(scope.operations.filter(operation => ['tree.list', 'file.read'].includes(operation.name)), [
        { name: 'tree.list', kind: 'read', label: { sv: 'Visa mappar och filer', en: 'Show folders and files' }, tool: 'workspace_tree_sek', ...(mode === 'box'
          ? { args: { scope: 'scope:workspace' }, ...expectedActionForm({
            $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'object',
            properties: { scope: { type: 'string', title: 'Scope' } }, required: ['scope'], additionalProperties: false,
          }, 'workspace_tree_sek') }
          : expectedActionForm(z.toJSONSchema(workspaceTreeToolInput, { target: 'draft-7', io: 'input' }), 'workspace_tree_sek')) },
        mode === 'box' ? { name: 'file.read', tool: 'file_read_sek', aliases: ['workspace_file_sek'] }
          : { name: 'file.read', kind: 'read', label: { sv: 'Läs en fil', en: 'Read a file' }, tool: 'file_read_sek', aliases: ['workspace_file_sek'], ...expectedActionForm(z.toJSONSchema(workspaceFileToolInput, { target: 'draft-7', io: 'input' }), 'file_read_sek') },
      ]);
      for (const operation of scope.operations) {
        // This harness registers the read surface alone; native steps belong to the enclosing server.
        if (['tree.list', 'file.read'].includes(operation.name)) assert.ok(f.actions.has(operation.tool));
        else assert.equal(operation.tool, operation.name);
      }
    }
  });

  test(`R9 ${mode}: describe declares its trusted consumer route`, async t => {
    const f = await readSurface(t, mode);
    assert.equal((await f.invoke('describe_workspace_sek')).route, mode === 'box' ? 'client' : 'shell');
  });

  test(`R9 ${mode}: native arguments use only family names and refuse path alternatives`, async t => {
    const f = await readSurface(t, mode);
    await f.put('note.md');
    assert.deepEqual(Object.keys(f.definitions.get('workspace_tree_sek').inputSchema.shape).sort(),
      mode === 'box' ? ['componentId', 'cursor', 'depth', 'limit', 'scope', 'scopeRef', 'under'] : ['cursor', 'depth', 'limit', 'scope', 'under']);
    assert.ok(f.definitions.has('file_read_sek'));
    for (const tool of ['file_read_sek', 'workspace_file_sek']) {
      assert.deepEqual(Object.keys(f.definitions.get(tool).inputSchema.shape).sort(), ['range', 'ref']);
      for (const input of [{ path: 'note.md' }, { ref: workspaceReadRef('note.md'), offset: 0 }, { ref: 'note.md' }]) {
        const reply = await f.invoke(tool, input);
        assert.equal(reply.code, 'INVALID_INPUT'); assert.equal(reply.effect, 'none');
        assert.equal(Object.hasOwn(reply, 'path'), false);
      }
    }
    if (mode === 'box') {
      const request = { scopeRef: 'scope:workspace', componentId: 'courses' };
      const reply = await f.invoke('workspace_tree_sek', request);
      assert.equal(reply.ok, true);
      assert.deepEqual(reply, await f.invoke('workspace_tree_sek', {}));
      for (const extra of [{ path: 'note.md' }, { depth: 0 }]) {
        const refused = await f.invoke('workspace_tree_sek', { ...request, ...extra });
        assert.equal(refused.code, 'INVALID_INPUT'); assert.equal(refused.effect, 'none');
      }
    } else assert.equal((await f.invoke('workspace_tree_sek', { scopeRef: 'scope:workspace' })).code, 'INVALID_INPUT');
  });

  test(`R9 ${mode}: housekeeping and internal entries are withheld on every read route`, async t => {
    const f = await readSurface(t, mode);
    await mkdir(join(f.allowed, 'ordinary'));
    await mkdir(join(f.allowed, '_system'));
    const withheld = ['.sekundanten.json', '.sekundanten-workspace.json', '.init-workspace-reservation.json',
      '.DS_Store', 'Thumbs.db', 'desktop.ini', 'ordinary/.DS_Store', '_system/private.md'];
    for (const path of withheld) await f.put(path);
    await f.put('ordinary/note.md');
    const listed = await f.invoke('workspace_tree_sek', { depth: 8 });
    assert.deepEqual(listed.entries.map(entry => entry.path), ['ordinary', 'ordinary/note.md']);
    // The family OS-metadata rule omits metadata without counting it as withheld.
    assert.equal(listed.withheld, 4);
    for (const path of withheld) {
      for (const tool of ['workspace_file_sek', 'file_read_sek']) {
        const reply = await f.invoke(tool, { ref: workspaceReadRef(path) });
        assert.equal(reply.code, 'NOT_FOUND'); assert.equal(JSON.stringify(reply).includes(path), false);
      }
      assert.equal((await f.invoke('workspace_tree_sek', { under: workspaceReadRef(path) })).code, 'NOT_FOUND');
    }
  });

  test(`R9 ${mode}: paging keeps withheld totals private and all listed files readable`, async t => {
    const f = await readSurface(t, mode);
    for (const path of ['a.md', 'b.md', 'c.md', 'desktop.ini']) await f.put(path);
    const first = await f.invoke('workspace_tree_sek', { limit: 1 });
    assert.equal(first.withheld, 0);
    assert.deepEqual(first.entries.map(entry => entry.path), ['a.md']);
    await rm(join(f.allowed, 'a.md'));
    const entries = [...first.entries]; let cursor = first.nextCursor, last;
    while (cursor) {
      last = await f.invoke('workspace_tree_sek', { limit: 1, cursor });
      entries.push(...last.entries); cursor = last.nextCursor;
      if (cursor) assert.equal(last.withheld, 0);
      assert.ok(entries.length <= 3);
    }
    // The family OS-metadata rule also applies to the final page's withheld total.
    assert.equal(last.withheld, 0);
    assert.deepEqual(entries.map(entry => entry.path), ['a.md', 'b.md', 'c.md']);
    for (const entry of entries.slice(1)) assert.equal((await f.invoke('file_read_sek', { ref: entry.ref })).sha256, entry.sha256);
    assert.equal((await f.invoke('workspace_tree_sek', { cursor: 'fabricated-foreign' })).code, 'BAD_CURSOR');
  });

  test(`R9 ${mode}: refs remain canonical across aliases and change on rename`, async t => {
    const f = await readSurface(t, mode);
    await f.put('note.md');
    const first = (await f.invoke('workspace_tree_sek')).entries[0];
    assert.equal(first.ref, 'sek-entry:bm90ZS5tZA');
    assert.equal((await f.invoke('file_read_sek', { ref: first.ref })).sha256, first.sha256);
    await fs.promises.rename(join(f.allowed, 'note.md'), join(f.allowed, 'renamed.md'));
    const renamed = (await f.invoke('workspace_tree_sek')).entries[0];
    assert.notEqual(renamed.ref, first.ref);
    for (const tool of ['file_read_sek', 'workspace_file_sek']) {
      assert.equal((await f.invoke(tool, { ref: first.ref })).code, 'NOT_FOUND');
      assert.equal((await f.invoke(tool, { ref: renamed.ref })).sha256, first.sha256);
      assert.equal((await f.invoke(tool, { ref: join(f.allowed, 'renamed.md') })).code, 'INVALID_INPUT');
    }
  });
}

test('basis 0.4.13 remembered roots with decomposed names stay bound across native sessions', async t => {
  const f = await fixture(t), root = join(f.allowed, 'ra\u0308kna');
  if (!await keepsNfdName(f.allowed)) { t.skip('filesystem distinguishes NFC and NFD spellings'); return; }
  await mkdir(root);
  const local = await f.connect();
  assert.equal((await yes(local, { root })).rootChosen, true);
  const proposed = await call(local, 'init_workspace_sek');
  const created = await call(local, 'init_workspace_sek', { location: proposed.proposal.path, confirm: proposed.confirmation.token });
  assert.equal(created.ok, true);
  await writeFile(join(created.workspace.path, 'note.md'), 'Fabricated decomposed-root bytes.');
  for (const sdk of [local, await f.connect(), await f.connect('box')]) {
    assert.equal(await observedWorkspace(sdk), created.workspace.ref);
    assert.equal((await call(sdk, 'file_read_sek', { ref: workspaceReadRef('note.md') })).content, 'Fabricated decomposed-root bytes.');
  }
});

test('native host elicitation is used only after the client declares form support', async t => {
  const f = await fixture(t), questions = [];
  const local = await f.connect('local', async request => {
    questions.push(request.params);
    return { action: 'accept', content: { confirm: true } };
  });
  const root = await call(local, 'init_workspace_sek', { root: f.allowed });
  assert.equal(root.confirmedBy, 'host');
  const location = join(f.allowed, 'Selected');
  const workspace = await call(local, 'init_workspace_sek', { location });
  assert.equal(workspace.confirmedBy, 'host');
  assert.equal(workspace.pointer, 'written');
  assert.equal(questions.length, 2);
  assert.equal(questions[0].message.includes(f.allowed), true);
  assert.equal(questions[1].message.includes(location), true);
  assert.equal(Object.hasOwn(workspace, 'confirmation'), false);
});

test('Desktop and NOVA local sessions follow the latest shared choice for every workspace operation', { timeout: testTime(240_000) }, async t => {
  const f = await fixture(t), desktop = await f.connect();
  await yes(desktop, { root: f.allowed });
  const a = await yes(desktop, { location: join(f.allowed, 'A') });
  await writeFile(join(a.workspace.path, 'note.md'), 'Fabricated A.');
  const nova = await f.connect();
  assert.equal((await call(nova, 'sekundanten_start')).workspaceRef, a.workspace.ref);
  assert.equal((await call(nova, 'own_work_create', { operationId: randomUUID(), title: 'Before', text: 'Fabricated A.' })).ok, true);
  await call(nova, 'support_discover');
  const aLog = await readFile(join(a.workspace.path, '_system/logs/delivery.jsonl'));
  const aOwn = await readdir(join(a.workspace.path, 'Eget material'));

  // Each operation is the first call after a pointer change, so another tool cannot mask a stale binding.
  const b = await yes(desktop, { location: join(f.allowed, 'B') });
  await writeFile(join(b.workspace.path, 'note.md'), 'Fabricated B.');
  const select = async name => {
    const location = join(f.allowed, name);
    const asked = await call(desktop, 'init_workspace_sek', { location });
    assert.ok(asked.confirmation);
    const chosen = await call(desktop, 'init_workspace_sek', { location, confirm: asked.confirmation.token });
    assert.equal(chosen.pointer, 'written');
  };
  const onB = async action => { await select('A'); await call(nova, 'sekundanten_start'); await select('B'); return action(); };
  for (const tool of ['file_read_sek', 'workspace_file_sek'])
    assert.equal((await onB(() => call(nova, tool, { ref: workspaceReadRef('note.md') }))).content, 'Fabricated B.');
  assert.equal((await onB(() => call(nova, 'workspace_tree_sek'))).workspace.ref, b.workspace.ref);
  assert.equal((await onB(() => call(nova, 'sekundanten_start'))).workspaceRef, b.workspace.ref);
  assert.equal((await onB(() => call(nova, 'own_work_describe'))).workspaceId, b.workspace.ref.slice('workspace:'.length));
  const saved = await onB(() => call(nova, 'own_work_create', { operationId: randomUUID(), title: 'After', text: 'Fabricated B.' }));
  assert.equal(saved.ok, true);
  assert.deepEqual(await readdir(join(a.workspace.path, 'Eget material')), aOwn);
  assert.deepEqual(await readdir(join(b.workspace.path, 'Eget material')), ['After.md']);
  let beforeRelease;
  for (const name of ['support_discover', 'support_prepare']) {
    const reply = await onB(() => call(nova, name, name === 'support_prepare' ? { id: 'making-sense', releaseIdentity: beforeRelease } : {}));
    assert.equal(reply.workspace.ref, b.workspace.ref);
    assert.equal(reply.folderLog, 'recorded');
    if (name === 'support_discover') beforeRelease = reply.releaseIdentity;
  }
  assert.deepEqual(await readFile(join(a.workspace.path, '_system/logs/delivery.jsonl')), aLog);
  assert.equal((await readFile(join(b.workspace.path, '_system/logs/delivery.jsonl'), 'utf8')).trim().split('\n').length, 2);
  await rm(join(f.root, 'state', createHash('sha256').update(f.allowed).digest('hex')));
  assert.equal((await call(nova, 'sekundanten_start')).folder.binding, 'unbound');
  assert.equal((await call(nova, 'own_work_create', { operationId: randomUUID(), title: 'Unavailable', text: 'Fabricated.' })).code, 'WORKSPACE_NOT_PROVISIONED');
});

test('fresh local and box sessions read a completed workspace with an ordinary layout folder missing', async t => {
  const f = await fixture(t), desktop = await f.connect();
  await yes(desktop, { root: f.allowed });
  const created = await yes(desktop, { location: join(f.allowed, 'Selected') });
  const path = created.workspace.path;
  await writeFile(join(path, 'note.md'), 'Fabricated surviving text.');
  const marker = await readFile(join(path, '.sekundanten.json'));
  await rm(join(path, 'kurser'), { recursive: true });
  for (const mode of ['local', 'box']) {
    const restarted = await f.connect(mode);
    if (mode === 'local') {
      const start = await call(restarted, 'sekundanten_start');
      assert.equal(start.workspaceRef, created.workspace.ref);
      assert.equal(start.folder.binding, 'bound-degraded');
    }
    const observer = mode === 'local' ? await f.connect('local', undefined, undefined, undefined, 'shell') : restarted;
    const described = await call(observer, 'describe_workspace_sek');
    assert.equal(described.workspace, created.workspace.ref);
    assert.equal(described.ok, false);
    assert.equal(described.code, 'PARTIAL');
    const listed = await call(restarted, 'workspace_tree_sek', { depth: 2 });
    assert.equal(listed.ok, true);
    assert.ok(listed.entries.some(entry => entry.path === 'note.md'));
    assert.equal((await call(restarted, 'workspace_file_sek', { ref: workspaceReadRef('note.md') })).content, 'Fabricated surviving text.');
    if (mode === 'local') {
      assert.equal((await call(restarted, 'own_work_create', { operationId: randomUUID(), title: 'Unavailable', text: 'Fabricated.' })).code, 'WORKSPACE_BINDING_CHANGED');
      assert.equal((await call(restarted, 'sekundanten_start')).folder.binding, 'bound-degraded');
    }
  }
  assert.deepEqual(await readFile(join(path, '.sekundanten.json')), marker);
  assert.equal((await readdir(path)).includes('kurser'), false);
  assert.deepEqual(await readdir(join(path, 'Eget material')), []);
});

test('native tree pages verify the binding without repeating full completion inspection', { concurrency: false }, async t => {
  const f = await fixture(t), location = join(f.allowed, 'Selected');
  const init = await WorkspaceInit.configure(process.cwd(), f.allowed, '1', { stateDir: join(f.root, 'state') });
  const asked = await init.run({ location });
  const created = await init.run({ location, confirm: asked.confirmation.token });
  assert.equal(created.ok, true);
  for (let index = 0; index < 100; index++) await writeFile(join(location, 'portfolio', `${String(index).padStart(3, '0')}.txt`), 'Fabricated page bytes.');
  let inspections = 0, enumerations = 0;
  const check = await Workspace.configure(f.allowed, init.config.layout, async path => { inspections++; return init.describe(path); });
  await check.bind(location, created.workspace.ref);
  inspections = 0;
  const actions = new Map();
  registerNovaSurface({ registerTool: (name, definition, action) => actions.set(name, action) },
    { name: 'sekundanten', version: '1', build: 'a'.repeat(64) }, 'instance:fabricated-native-page', {
      check, init, refresh: async () => assert.equal((await init.readPointer()).location, location),
    }, true);
  const original = fs.promises.readdir;
  fs.promises.readdir = async function(path, options) {
    if (path === location || String(path).startsWith(location + (process.platform === 'win32' ? '\\' : '/'))) enumerations++;
    return original.call(this, path, options);
  };
  syncBuiltinESMExports();
  try {
    const page = (await actions.get('workspace_tree_sek')({ under: workspaceReadRef('portfolio'), limit: 1 })).structuredContent;
    assert.equal(page.ok, true);
    assert.deepEqual(page.entries.map(entry => entry.path), ['portfolio/000.txt']);
    assert.equal(inspections, 0);
    assert.equal(enumerations, 2);
    // The cheaper read check still refuses a changed marker.
    await writeFile(join(location, '.sekundanten.json'), '{}');
    assert.equal((await actions.get('workspace_tree_sek')({})).structuredContent.code, 'NOT_FOUND');
  } finally { fs.promises.readdir = original; syncBuiltinESMExports(); }
});

test('R9 refresh preserves a session choice when an unchanged OK pointer names a workspace without its reservation', async t => {
  const f = await fixture(t), desktop = await f.connect();
  await yes(desktop, { root: f.allowed });
  const a = await yes(desktop, { location: join(f.allowed, 'A') });
  await writeFile(join(a.workspace.path, 'note.md'), 'Fabricated session choice.');
  const b = await yes(desktop, { location: join(f.allowed, 'B') });
  await rm(join(b.workspace.path, '.init-workspace-reservation.json'));
  const init = await WorkspaceInit.configure(process.cwd(), f.allowed, '1', { stateDir: join(f.root, 'state') });
  assert.equal((await init.readPointer()).location, b.workspace.path);
  const refused = await init.describe(b.workspace.path);
  assert.equal(refused.code, 'UNKNOWN');
  assert.equal(refused.step, 'reservation');

  const local = await f.connect();
  const recognised = await call(local, 'init_workspace_sek', { location: a.workspace.path });
  assert.equal(recognised.ok, true);
  assert.equal(recognised.alreadyInitialised, true);
  assert.equal(recognised.pointer, 'not-written');
  assert.equal((await call(local, 'sekundanten_start')).workspaceRef, a.workspace.ref);
  assert.equal((await call(local, 'workspace_tree_sek')).workspace.ref, a.workspace.ref);
  for (const tool of ['file_read_sek', 'workspace_file_sek'])
    assert.equal((await call(local, tool, { ref: workspaceReadRef('note.md') })).content, 'Fabricated session choice.');

  const box = await f.connect('box');
  assert.equal((await call(box, 'describe_workspace_sek')).workspace, null);
  const c = await yes(desktop, { location: join(f.allowed, 'C') });
  for (const sdk of [local, box])
    assert.equal(await observedWorkspace(sdk), c.workspace.ref);
  await rm(join(f.root, 'state', createHash('sha256').update(f.allowed).digest('hex')));
  for (const sdk of [local, box]) {
    assert.equal(await observedWorkspace(sdk), null);
    if (sdk === box) assert.equal((await call(box, 'describe_workspace_sek')).readOnly, false);
    else {
      const start = await call(sdk, 'sekundanten_start');
      assert.equal(start.tools.init_workspace_sek, 'available');
      assert.doesNotMatch(start.instructions, /read-only/);
    }
    assert.equal((await call(sdk, 'workspace_tree_sek')).code, 'NOT_FOUND');
  }
});

test('R9 overlapping native refreshes share one pointer read and leave a consistent binding', async t => {
  const f = await fixture(t), desktop = await f.connect();
  await yes(desktop, { root: f.allowed });
  const b = await yes(desktop, { location: join(f.allowed, 'B') });
  const gate = name => join(f.root, name);
  const preload = gate('refresh-hook.mjs');
  // Hold one real pointer result across another client's switch. Signal the second handler's
  // entry after it has called refresh, so no delay or scheduler guess establishes the overlap.
  await writeFile(preload, `
    import { existsSync, writeFileSync } from 'node:fs';
    import { access } from 'node:fs/promises';
    import { setTimeout } from 'node:timers/promises';
    import { WorkspaceInit } from ${JSON.stringify(pathToFileURL(resolve('dist/init-workspace.js')).href)};
    import { McpServer } from ${JSON.stringify(pathToFileURL(resolve('node_modules/@modelcontextprotocol/sdk/dist/esm/server/mcp.js')).href)};
    const gate = name => ${JSON.stringify(f.root)} + '/' + name;
    const originalRead = WorkspaceInit.prototype.readPointer;
    let reads = 0;
    WorkspaceInit.prototype.readPointer = async function() {
      if (!existsSync(gate('armed'))) return originalRead.call(this);
      const current = ++reads;
      writeFileSync(gate('reads'), String(reads));
      const pointer = await originalRead.call(this);
      if (current === 1) {
        writeFileSync(gate('entered'), '');
        while (!await access(gate('release')).then(() => true, () => false)) await setTimeout(5);
      }
      return pointer;
    };
    const originalRegister = McpServer.prototype.registerTool;
    McpServer.prototype.registerTool = function(name, definition, action) {
      return originalRegister.call(this, name, definition, (...args) => {
        const reply = action(...args);
        if (name === 'sekundanten_start' && existsSync(gate('armed'))) writeFileSync(gate('second-started'), '');
        return reply;
      });
    };
  `);
  const local = await f.connect('local', undefined, undefined, preload);
  const waitFor = async name => {
    for (let attempt = 0; attempt < testTime(1000); attempt++) {
      if (fs.existsSync(gate(name))) return;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.fail(`Refresh gate ${name} was not reached.`);
  };
  await writeFile(gate('armed'), '');
  const first = call(local, 'workspace_tree_sek');
  let second, c, reads;
  try {
    await waitFor('entered');
    c = await yes(desktop, { location: join(f.allowed, 'C') });
    second = call(local, 'sekundanten_start');
    await waitFor('second-started');
    reads = Number(await readFile(gate('reads'), 'utf8'));
  } finally {
    await writeFile(gate('release'), '');
    await Promise.allSettled([first, second]);
  }
  const [tree, described] = await Promise.all([first, second]);
  assert.equal(reads, 1, 'Overlapping refresh callers must await one pointer read.');
  assert.equal(tree.workspace.ref, b.workspace.ref);
  assert.equal(described.workspaceRef, tree.workspace.ref);
  // The next refresh sees the genuinely newer shared choice.
  assert.equal((await call(local, 'sekundanten_start')).workspaceRef, c.workspace.ref);
  assert.equal((await call(local, 'workspace_tree_sek')).workspace.ref, c.workspace.ref);
});

for (const refusal of ['POINTER_MISSING', 'POINTER_INVALID']) {
  for (const followed of [false, true]) {
    test(`R9 refresh preserves a session choice after unchanged ${refusal}, previously followed: ${followed}`, async t => {
      const f = await fixture(t), desktop = await f.connect();
      await yes(desktop, { root: f.allowed });
      const a = await yes(desktop, { location: join(f.allowed, 'A') });
      await writeFile(join(a.workspace.path, 'note.md'), 'Fabricated session choice.');
      const b = await yes(desktop, { location: join(f.allowed, 'B') });
      const pointer = join(f.root, 'state', createHash('sha256').update(f.allowed).digest('hex'));
      let local;
      if (followed) {
        local = await f.connect();
        assert.equal((await call(local, 'sekundanten_start')).workspaceRef, b.workspace.ref);
      }
      if (refusal === 'POINTER_MISSING') await rm(pointer);
      else await writeFile(pointer, '../outside');
      local ??= await f.connect();
      assert.equal((await call(local, 'sekundanten_start')).workspaceRef, null);
      const recognised = await call(local, 'init_workspace_sek', { location: a.workspace.path });
      assert.equal(recognised.ok, true);
      assert.equal(recognised.alreadyInitialised, true);
      assert.equal(recognised.pointer, 'not-written');
      assert.equal((await call(local, 'sekundanten_start')).workspaceRef, a.workspace.ref);
      assert.equal((await call(local, 'workspace_tree_sek')).ok, true);
      assert.equal((await call(local, 'file_read_sek', { ref: workspaceReadRef('note.md') })).content, 'Fabricated session choice.');
      assert.equal((await call(local, 'own_work_create', { operationId: randomUUID(), title: 'Chosen', text: 'Fabricated.' })).ok, true);
      const box = await f.connect('box');
      assert.equal((await call(box, 'describe_workspace_sek')).workspace, null);

      // A changed refusal discards the local choice; selecting again lasts through repeated reads.
      if (refusal === 'POINTER_MISSING') await writeFile(pointer, '../outside');
      else await rm(pointer);
      assert.equal((await call(local, 'sekundanten_start')).workspaceRef, null);
      await call(local, 'init_workspace_sek', { location: a.workspace.path });
      assert.equal((await call(local, 'sekundanten_start')).workspaceRef, a.workspace.ref);

      // Another client's valid choice takes over, and losing that followed pointer unbinds both modes.
      const c = await yes(desktop, { location: join(f.allowed, 'C') });
      for (const sdk of [local, box])
        assert.equal(await observedWorkspace(sdk), c.workspace.ref);
      await rm(pointer);
      for (const sdk of [local, box]) {
        assert.equal(await observedWorkspace(sdk), null);
        assert.equal((await call(sdk, 'workspace_tree_sek')).code, 'NOT_FOUND');
      }
    });
  }
}

for (const followed of [false, true]) {
  test(`C43 a missing recorded target requires a fresh yes, previously followed: ${followed}`, async t => {
    const f = await fixture(t), desktop = await f.connect();
    await yes(desktop, { root: f.allowed });
    const a = await yes(desktop, { location: join(f.allowed, 'A') });
    await writeFile(join(a.workspace.path, 'note.md'), 'Fabricated recovered choice.');
    const b = await yes(desktop, { location: join(f.allowed, 'B') });
    const pointer = join(f.root, 'state', createHash('sha256').update(f.allowed).digest('hex'));
    let local;
    if (followed) {
      local = await f.connect();
      assert.equal((await call(local, 'sekundanten_start')).workspaceRef, b.workspace.ref);
    }
    // Keep the displaced folder until every client's pending logger has closed.
    await rename(b.workspace.path, b.workspace.path + '-displaced');
    const recorded = await readFile(pointer);
    local ??= await f.connect();
    assert.equal((await call(local, 'sekundanten_start')).workspaceRef, null);
    const question = await call(local, 'init_workspace_sek', { location: a.workspace.path });
    assert.equal(question.ok, false);
    assert.equal(question.code, 'NEEDS_CONFIRMATION');
    assert.equal((await call(local, 'workspace_tree_sek')).code, 'NOT_INITIALISED');
    assert.equal((await call(local, 'init_workspace_sek', { location: a.workspace.path, confirm: true })).code, 'CONFIRMATION_TOKEN_REQUIRED');
    assert.deepEqual(await readFile(pointer), recorded);
    const recovered = await call(local, 'init_workspace_sek', { location: a.workspace.path, confirm: question.confirmation.token });
    assert.equal(recovered.ok, true);
    assert.equal(recovered.alreadyInitialised, true);
    assert.equal(recovered.pointer, 'written');
    assert.equal((await call(local, 'sekundanten_start')).workspaceRef, a.workspace.ref);
    assert.equal((await call(local, 'workspace_tree_sek')).ok, true);
    assert.equal((await call(local, 'file_read_sek', { ref: workspaceReadRef('note.md') })).content, 'Fabricated recovered choice.');
    assert.equal((await call(local, 'own_work_create', { operationId: randomUUID(), title: 'Chosen', text: 'Fabricated.' })).ok, true);
    const box = await f.connect('box');
    assert.equal((await call(box, 'describe_workspace_sek')).workspace, a.workspace.ref);
    const c = await yes(desktop, { location: join(f.allowed, 'C') });
    for (const sdk of [local, box]) assert.equal(await observedWorkspace(sdk), c.workspace.ref);
    await rm(pointer);
    for (const sdk of [local, box]) {
      assert.equal(await observedWorkspace(sdk), null);
      assert.equal((await call(sdk, 'workspace_tree_sek')).code, 'NOT_FOUND');
    }
  });
}

for (const selection of ['not-written', 'declined remember', 'preset']) {
  test(`decomposed root and workspace bind in the native session with ${selection} and no pointer`, async t => {
    const f = await fixture(t), root = join(f.allowed, 'ra\u0308kna');
    if (!await keepsNfdName(f.allowed)) { t.skip('filesystem distinguishes NFC and NFD spellings'); return; }
    await mkdir(root);
    const original = await f.connect();
    await yes(original, { root });
    const location = join(root, 'arbetsa\u0308ta').normalize('NFC');
    const created = await yes(original, { location });
    assert.equal(created.ok, true);
    await writeFile(join(location, 'note.md'), 'Fabricated session-bound text.');
    const pointer = join(f.root, 'state', createHash('sha256').update(await realpath(root)).digest('hex'));
    await rm(pointer);
    const local = await f.connect('local', selection === 'declined remember'
      ? async () => ({ action: 'decline' }) : undefined, selection === 'preset' ? root.normalize('NFC') : undefined);
    const recognised = await call(local, 'init_workspace_sek', { location });
    assert.equal(recognised.ok, true);
    assert.equal(recognised.pointer, 'not-written');
    assert.equal((await call(local, 'sekundanten_start')).folder.binding, 'bound');
    assert.equal((await call(local, 'sekundanten_start')).workspaceRef, created.workspace.ref);
    assert.equal((await call(local, 'workspace_tree_sek')).ok, true);
    for (const tool of ['file_read_sek', 'workspace_file_sek'])
      assert.equal((await call(local, tool, { ref: workspaceReadRef('note.md') })).content, 'Fabricated session-bound text.');
    assert.equal((await readdir(join(f.root, 'state'))).includes(pointer.split(/[\\/]/).at(-1)), false);
    // A fresh session still needs an explicit workspace selection when there is no pointer.
    const box = await f.connect('box');
    assert.equal((await call(box, 'describe_workspace_sek')).workspace, null);
  });
}

for (const mode of ['local', 'box']) test(`the ${mode} opening notice is brief and describes files only where they can be sent`, async t => {
  const f = await fixture(t), sdk = await f.connect(mode);
  const base = 'Det här är en testversion av Sekundanten. Den kan ändras och innehålla fel.';
  const files = 'Om AI:n inte har hela filen oförändrad lägger du den själv i Osorterat.';
  const notice = mode === 'box' ? base : `${base} ${files}`;
  const availability = mode === 'box' ? ` ${boxStorage.en} Set-up, upgrade, context, ordinary study-file editing and course creation are unavailable.` : '';
  assert.ok(sdk.getInstructions().endsWith(`Mention the test-version notice returned by ${mode === 'box' ? 'describe_workspace_sek' : 'sekundanten_start'} once at the start, in their announced language${mode === 'box' ? '.' : ', and state the version reported by sekundanten_start.'}${availability}`));
  const description = await call(sdk, mode === 'box' ? 'describe_workspace_sek' : 'sekundanten_start');
  assert.equal(mode === 'box' ? description.notice.sv : description.notice, notice);
  if (mode === 'local') {
    assert.equal((await call(sdk, 'sekundanten_start')).notice, notice);
    const tool = (await sdk.listTools()).tools.find(tool => tool.name === 'material_add_sek');
    assert.match(tool.description, /Never retype or re-encode a file yourself/);
    assert.match(tool.description, /exact bytes from the client.*ask the person to put the file in Osorterat/);
  }
});


test('depth-five tree pages budget the complete decorated text and retain every admitted entry', async t => {
  const f = await logFixture(t), setup = await f.initialise();
  const request = { workspaceRef: setup.workspace.ref, name: 'Fabricated tree budget course', operationId: randomUUID() };
  const question = await f.call('init_course', request);
  assert.equal((await f.call('init_course', { ...request, confirm: question.confirmation.token })).ok, true);
  // Each visible folder is followed by a withheld child before traversal reaches the next visible sibling.
  // A budget stop after that sibling must not count the child again on continuation.
  for (let index = 0; index < 40; index++)
    await mkdir(join(f.root, `Fabricated budget ${String(index).padStart(2, '0')}`, '_system'), { recursive: true });
  const reader = new WorkspaceRead('fabricated-budget-reference', async () => ({ path: f.root, ref: setup.workspace.ref }));
  const reference = await reader.tree({ depth: 5, limit: 500 }, () => 0);
  assert.equal(reference.ok, true); assert.equal(reference.nextCursor, null);
  const expected = reference.entries.map(entry => entry.path);
  const paths = [], sizes = []; let cursor, withheld = 0;
  do {
    const reply = await f.sdk.callTool({ name: 'workspace_tree_sek', arguments: { depth: 5, ...(cursor ? { cursor } : {}) } });
    const page = reply.structuredContent;
    assert.equal(page.ok, true, JSON.stringify(page));
    assert.equal(reply.content[0].text, JSON.stringify(page));
    sizes.push(reply.content[0].text.length);
    assert.ok(reply.content[0].text.length < 40000, `Tree page has ${reply.content[0].text.length} characters`);
    assert.ok(page.entries.length > 0);
    assert.ok(page.entries.every(entry => entry.actions.length === 1));
    withheld += page.withheld;
    paths.push(...page.entries.map(entry => entry.path)); cursor = page.nextCursor;
    assert.ok(sizes.length < 30);
  } while (cursor);
  assert.ok(sizes.length > 1);
  assert.deepEqual(paths, expected); assert.equal(new Set(paths).size, expected.length);
  assert.equal(withheld, reference.withheld);
  t.diagnostic(`Tree page text sizes: ${sizes.join(', ')} characters`);
});

test('local Reader keeps Teori available before setup without declaring saving', async t => {
  const f = await fixture(t), sdk = await f.connect('local', undefined, undefined, undefined, 'shell', true);
  const description = await call(sdk, 'describe_workspace_sek');
  assert.equal(description.readOnly, true);
  assert.equal(description.workspace, null);
  assert.ok(description.components.some(component => component.label === 'Teori'));
  assert.deepEqual(description.actions.map(action => action.tool), ['workspace_tree_sek', 'file_read_sek', 'method_read_sek']);
  assert.equal(description.components.some(component => Object.hasOwn(component, 'addTarget')), false);
});
