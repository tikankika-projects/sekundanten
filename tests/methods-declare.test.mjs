import { expectedActionForm } from './field-labels.mjs';
import { validateShellCredential } from '../dist/launch-route.js';
import { credentialEnvironment } from './helpers.mjs';
import { cleanupAfterTest } from './helpers.mjs';
import { z } from 'zod';
import { methodInput } from '../dist/shell-declarations.js';
import { emptyToolInput } from '../dist/tool-inputs.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { loadCatalogue } from '../dist/catalogue.js';
import { createServer } from '../dist/server.js';
import { Diagnostics } from '../dist/diagnostics.js';
import { Workspace } from '../dist/workspace.js';
import { componentFixture, methodReply, methodTools, checkoutDiagnostics, fixture, hash, rows, snapshot as strictSnapshot, snapshotWithoutCallLog as snapshot } from './helpers.mjs';

const call = async (client, name, args = {}) => {
  const reply = await client.callTool({ name, arguments: args });
  return methodTools.includes(name) ? methodReply(reply) : reply.structuredContent;
};
async function setup(t, { mode = 'local', bound = true, headings = false, route = 'client', components = false } = {}) {
  const f = await (components ? componentFixture() : fixture());
  cleanupAfterTest(t, () => server.close(), 'close'); cleanupAfterTest(t, () => client.close(), 'close'); cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  if (headings) {
    // Fabricated fixture variants verify authored labels and the no-heading fallback.
    for (const [id, body] of [
      ['parent', '```md\n# Fenced example\n```\n\n# Förälderns egen rubrik\n\n# Later heading\n'],
      ['part', '## A second-level heading only\n\nFabricated body.\n'],
    ]) {
      const source = `---\nversion: "1.0.0"\n---\n\n${body}`;
      await writeFile(join(f.bundle, `${id}.md`), source);
      f.manifest.texts.find(text => text.id === id).sourceSha256 = hash(source);
    }
    await f.save();
  }
  const catalogue = await loadCatalogue(f.path);
  const root = await realpath(f.root), folder = join(root, 'workspace');
  const layout = { folders: ['own'], files: [], scopes: [], components: [{ kind: 'own', folder: 'own' }] };
  const ref = 'workspace:methods-declare-fixture';
  const check = await Workspace.configure(root, layout, async () => ({ ok: true, workspace: ref }));
  if (bound) {
    await mkdir(join(folder, 'own'), { recursive: true });
    await writeFile(join(folder, '.sekundanten.json'), JSON.stringify({
      format: 'init-workspace-basis-1', service: 'sek', workspace: ref, mode: 'local', layout,
    }));
    await check.bind(folder, ref);
    assert.equal((await check.check()).binding, 'bound');
  }
  const workspace = { check, init: { config: { mode, layout },
    inspectLayout: async () => [{ path: 'own', status: 'present' }],
    inspectionComponents: async () => layout.components } };
  const logs = await checkoutDiagnostics(t, 'methods-declare');
  const server = createServer(catalogue, new Diagnostics(logs),
    { name: 'sekundanten', version: 'test', build: 'a'.repeat(64) }, { workspace, clientLabel: 'fixture-client', route, ...(route === 'shell' ? { checkCredential: await validateShellCredential(process.cwd(), [root],
      { ...process.env, ...await credentialEnvironment(t) }, mode === 'box') } : {}) });
  const client = new Client({ name: 'methods-declare-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return { ...f, catalogue, client, logs, server, folder };
}

for (const tool of ['describe_workspace_sek', 'workspace_tree_sek']) test(`${tool} first append creates only the call log and its ancestors in an existing workspace`, async t => {
  const route = tool === 'describe_workspace_sek' ? 'shell' : 'client';
  const f = await setup(t, { route });
  const before = await strictSnapshot(f.folder);
  assert.equal((await call(f.client, tool)).ok, true);
  await f.server.close();
  const after = await strictSnapshot(f.folder);
  const created = after.filter(([path]) => !before.some(([previous]) => previous === path));
  assert.deepEqual(created.map(([path]) => path), ['_system', '_system/logs', '_system/logs/calls.jsonl']);
  assert.deepEqual(after.filter(([path]) => !created.some(([added]) => added === path)), before);
  const lines = await rows(join(f.folder, '_system/logs/calls.jsonl'));
  assert.equal(lines.length, 1);
  assert.equal(lines[0].tool, tool);
  assert.deepEqual(lines[0].caller, { route, client: 'fixture-client' });
});

test('describe names exactly the enabled workspace call-log files without promising a size or age bound', async t => {
  const f = await setup(t, { route: 'shell' });
  const described = await call(f.client, 'describe_workspace_sek');
  assert.deepEqual(described.callLog, { base: 'workspace', files: ['_system/logs/calls.jsonl', '_system/logs/calls.1.jsonl'] });
});

for (const options of [{ bound: false }, { mode: 'box' }]) test(`describe omits a disabled call log: ${JSON.stringify(options)}`, async t => {
  const f = await setup(t, { ...options, route: 'shell' });
  const described = await call(f.client, 'describe_workspace_sek');
  assert.equal(Object.hasOwn(described, 'callLog'), false);
});

for (const mode of ['local', 'box']) test(`methods declaration has the exact component and native scope after existing declarations: ${mode}`, async t => {
  const f = await setup(t, { route: 'shell', mode });
  const discovery = await call(f.client, 'support_discover');
  const described = await call(f.client, 'describe_workspace_sek');
  const components = described.components.filter(component => component.kind === 'methods');
  assert.equal(components.length, 1);
  assert.deepEqual(components[0], {
    kind: 'methods', id: 'methods', label: 'Teori', scope: { ref: 'scope:methods', kind: 'methods' },
    operations: [{ name: 'method.read', kind: 'operation', label: { sv: 'Läs', en: 'Read' }, tool: 'method_read_sek', ...expectedActionForm(z.toJSONSchema(methodInput, { target: 'draft-7', io: 'input' }), 'method_read_sek') }],
    state: 'available', stateLabel: { sv: 'Metodstödet är tillgängligt', en: 'Method support is available' },
    presentation: ['list'], listing: { order: null },
    releaseIdentity: discovery.releaseIdentity,
    items: [
      { id: 'foundation', label: 'foundation', version: '1.0.0' },
      { id: 'entry', label: 'entry', version: '1.0.0' },
      { id: 'parent', label: 'parent', version: '1.0.0' },
      { id: 'part', label: 'part', version: '1.0.0', group: 'parent' },
    ],
  });
  assert.equal(described.components.at(-1), components[0]);
  assert.deepEqual(described.scopes.map(scope => scope.ref), ['scope:workspace', 'scope:methods']);
  assert.deepEqual(described.scopes[1], { ref: 'scope:methods', kind: 'methods', label: { sv: 'Teori', en: 'Theory' },
    operations: [{ name: 'method.read', kind: 'operation', label: { sv: 'Läs', en: 'Read' }, tool: 'method_read_sek', ...expectedActionForm(z.toJSONSchema(methodInput, { target: 'draft-7', io: 'input' }), 'method_read_sek') }] });
  const tools = (await f.client.listTools()).tools.map(tool => tool.name);
  assert.ok(tools.includes(described.scopes[1].operations[0].tool));
});

test('methods declaration items match discovery order and every served heading and version', async t => {
  const f = await setup(t, { route: 'shell' });
  const discovery = await call(f.client, 'support_discover');
  const described = await call(f.client, 'describe_workspace_sek');
  const component = described.components.find(component => component.kind === 'methods');
  assert.ok(component);
  assert.deepEqual(component.items.map(item => item.id), ['foundation', 'entry', ...discovery.available.map(item => item.id)]);
  for (const item of component.items) {
    const read = await call(f.client, 'method_read_sek', { id: item.id, releaseIdentity: component.releaseIdentity });
    assert.equal(read.ok, true);
    const text = read.texts.find(text => text.id === item.id);
    assert.ok(text);
    assert.equal(item.version, text.version);
    assert.equal(item.label, /^# (.+)$/m.exec(text.body)[1]);
    if (item.id === 'part') assert.equal(item.group, component.items.find(item => item.id === 'parent').label);
    else assert.equal(Object.hasOwn(item, 'group'), false);
  }
});

test('methods declaration omits the existing blocked fixture and undeclared identifiers', async t => {
  const f = await setup(t, { route: 'shell' });
  const described = await call(f.client, 'describe_workspace_sek');
  const component = described.components.find(component => component.kind === 'methods');
  assert.ok(component);
  assert.equal(component.items.some(item => item.id === 'blocked'), false);
  assert.equal(component.items.some(item => item.id === 'undeclared'), false);
  for (const [id, code] of [['blocked', 'METHOD_UNAVAILABLE'], ['undeclared', 'UNKNOWN_METHOD']]) {
    assert.equal((await call(f.client, 'method_read_sek', { id, releaseIdentity: component.releaseIdentity })).code, code);
  }
});

test('methods declaration uses the first body heading outside fences and falls back to the id', async t => {
  const f = await setup(t, { headings: true, route: 'shell' });
  const described = await call(f.client, 'describe_workspace_sek');
  const component = described.components.find(component => component.kind === 'methods');
  assert.ok(component);
  assert.deepEqual(component.items.find(item => item.id === 'parent'),
    { id: 'parent', label: 'Förälderns egen rubrik', version: '1.0.0' });
  assert.deepEqual(component.items.find(item => item.id === 'part'),
    { id: 'part', label: 'part', version: '1.0.0', group: 'Förälderns egen rubrik' });
});

for (const [name, body, label] of [
  ['leading spaces', '  # Title\n', 'Title'],
  ['closing hashes', '# Title ##\n', 'Title'],
  ['trailing spaces', '# Title   \n', 'Title'],
  ['CRLF body', '# Title\r\n\r\nFabricated body.\r\n', 'Title'],
  ['tab separator', '#\tTitle\n', 'Title'],
  ['uncapped authored text', `# ${'Authored words '.repeat(100)}stay\n`, `${'Authored words '.repeat(100)}stay`],
  ['mixed fences', '````md\n# Example\n```\n# Still fenced\n~~~~\n# Still fenced\n```` trailing text\n# Still fenced\n`````\n  ~~~md\n# Example\n  ~~~~\t\n# Title\n', 'Title'],
]) {
  test(`methods declaration labels preserve the heading text with ${name}`, async t => {
    const f = await fixture();
    t.after(() => rm(f.root, { recursive: true, force: true }));
    const source = `---\nversion: "1.0.0"\n---\n${body}`;
    await writeFile(join(f.bundle, 'parent.md'), source);
    f.manifest.texts.find(text => text.id === 'parent').sourceSha256 = hash(source);
    await f.save();
    const catalogue = await loadCatalogue(f.path);
    assert.equal(catalogue.methodItems().find(item => item.id === 'parent').label, label);
    assert.equal(catalogue.methodItems().find(item => item.id === 'part').group, label);
    assert.equal(catalogue.prepare('parent', catalogue.releaseIdentity).texts.at(-1).body, body);
  });
}

test('Teori keeps declaration items and their authored labels when reads supply only the method closure', async t => {
  const f = await setup(t, { components: true, route: 'shell' });
  const described = await call(f.client, 'describe_workspace_sek');
  const items = described.components.find(component => component.kind === 'methods').items;
  assert.deepEqual(items.map(item => item.id), f.manifest.texts.map(text => text.id));
  for (const id of f.sources.keys()) assert.deepEqual(items.find(item => item.id === id), { id, label: id, version: '1.0.0' });
  const read = await call(f.client, 'method_read_sek', { id: 'examine-a-claim', releaseIdentity: f.catalogue.releaseIdentity });
  assert.deepEqual(read.texts.map(text => text.id), ['foundation', 'parent', 'part']);
  const after = await call(f.client, 'describe_workspace_sek');
  assert.deepEqual(after.components.find(component => component.kind === 'methods').items, items);
});

test('methods declaration is available before workspace setup', async t => {
  const f = await setup(t, { bound: false, route: 'shell' });
  const described = await call(f.client, 'describe_workspace_sek');
  assert.equal(described.workspace, null);
  assert.equal(described.components.filter(component => component.kind === 'methods').length, 1);
  assert.equal(described.scopes.filter(scope => scope.ref === 'scope:methods').length, 1);
});

test('methods declaration changes only the call log and preserves delivery and technical diagnostics', async t => {
  const f = await setup(t, { route: 'shell' });
  const untouched = await snapshot(f.root), emptyLogs = await strictSnapshot(f.logs);
  await call(f.client, 'describe_workspace_sek');
  assert.deepEqual(await snapshot(f.root), untouched);
  assert.deepEqual(await strictSnapshot(f.logs), emptyLogs);
  // Seed a shown row so describe must preserve an existing folder log as well.
  assert.equal((await call(f.client, 'method_read_sek', { id: 'foundation', releaseIdentity: f.catalogue.releaseIdentity })).ok, true);
  const before = await snapshot(f.root), logs = await strictSnapshot(f.logs);
  await call(f.client, 'describe_workspace_sek');
  assert.deepEqual(await snapshot(f.root), before);
  assert.deepEqual(await strictSnapshot(f.logs), logs);
  await f.server.close();
  const calls = await rows(join(f.folder, '_system/logs/calls.jsonl'));
  assert.equal(calls.filter(row => row.tool === 'describe_workspace_sek').length, 2);
});

test('box describe labels the workspace and exposes methods without writing a log', async t => {
  const f = await setup(t, { mode: 'box' });
  const before = await snapshot(f.root), logs = await strictSnapshot(f.logs);
  const described = await call(f.client, 'describe_workspace_sek');
  assert.equal(described.components.filter(component => component.kind === 'methods').length, 1);
  assert.deepEqual(described.components.filter(component => component.kind === 'own'), [{ kind: 'own', folder: 'own', actions: [], state: 'present',
    stateLabel: { sv: 'Mappen finns', en: 'Folder present' }, links: [{ rel: 'folder', ref: 'sek-entry:b3du' }] }]);
  assert.deepEqual(described.components.map(component => component.kind), ['own', 'memos', 'ai-requests', 'methods']);
  for (const id of ['memos', 'ai-requests']) {
    const component = described.components.find(component => component.id === id);
    assert.deepEqual(component.scope, { ref: 'scope:workspace', kind: 'workspace' });
    assert.equal(component.operations.length, 1);
    assert.deepEqual(component.operations[0].args, { scopeRef: 'scope:workspace', componentId: id });
  }
  assert.deepEqual(described.scopes, [{ ref: 'scope:workspace', kind: 'workspace', label: { sv: 'Studiemappen', en: 'Study folder' }, listing: { order: {
    sv: 'Mappar visas före filer. Namnen följer en fast teckenordning: A–Z före a–z och till exempel ä, å och ö efter z. Innehållet i en mapp följer direkt efter mappen.',
    en: 'Folders come before files. Names follow a fixed character order: A–Z before a–z, and for example ä, å and ö after z. Each folder is followed immediately by its contents.',
  } }, topBar: [{ scopeRef: 'scope:workspace', componentId: 'memos', label: { sv: 'Memon', en: 'Memos' } },
    { scopeRef: 'scope:workspace', componentId: 'ai-requests', label: { sv: 'AI-uppdrag', en: 'AI requests' } }], operations: [
    { name: 'tree.list', kind: 'read', label: { sv: 'Visa mappar och filer', en: 'Show folders and files' }, tool: 'workspace_tree_sek', args: { scope: 'scope:workspace' }, ...expectedActionForm({
      $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'object',
      properties: { scope: { type: 'string', title: 'Scope' } }, required: ['scope'], additionalProperties: false,
    }, 'workspace_tree_sek') },
    { name: 'file.read', tool: 'file_read_sek', aliases: ['workspace_file_sek'] },
    { name: 'support_discover', kind: 'operation', label: { sv: 'Börja med Sekundanten', en: 'Start with Sekundanten' }, tool: 'support_discover', args: {}, ...expectedActionForm(z.toJSONSchema(emptyToolInput, { target: 'draft-7', io: 'input' }), 'support_discover') },
    { name: 'support_prepare', kind: 'operation', label: { sv: 'Hämta metodstöd', en: 'Get method support' }, tool: 'support_prepare', ...expectedActionForm(z.toJSONSchema(methodInput, { target: 'draft-7', io: 'input' }), 'support_prepare') },
  ] }, { ref: 'scope:methods', kind: 'methods', label: { sv: 'Teori', en: 'Theory' }, operations: [
    { name: 'method.read', kind: 'operation', label: { sv: 'Läs', en: 'Read' }, tool: 'method_read_sek', ...expectedActionForm(z.toJSONSchema(methodInput, { target: 'draft-7', io: 'input' }), 'method_read_sek') },
  ] }]);
  assert.equal((await f.client.listTools()).tools.some(tool => tool.name === 'method_read_sek'), true);
  assert.deepEqual(await snapshot(f.root), before);
  assert.deepEqual(await strictSnapshot(f.logs), logs);
});
