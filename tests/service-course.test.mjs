import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { logFixture } from './log-fixture.mjs';
import { fixture, cleanupAfterTest } from './helpers.mjs';
import { declaredInputs } from '../scripts/chatgpt-plugin.mjs';
import { personViewEvidence } from './contract-processes/amendment019.mjs';

const binding = { scopeRef: 'scope:workspace', componentId: 'service-course' };
const asset = new URL('../assets/service-course/about-sekundanten.md', import.meta.url);
function readOnly(value) {
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    assert.ok(!['editAction', 'removeAction', 'addAction', 'serves'].includes(key), key);
    if (key === 'actions') assert.ok(child.every(action => action.kind === 'read'));
    readOnly(child);
  }
}
const pointer = (reply, path) => path.slice(1).split('/').reduce((value, key) => value[key], reply);

test('box shell opens one bound lessons read, then each supplied document on its own read', async t => {
  const f = await logFixture(t, { mode: 'box', route: 'shell' });
  const description = await f.call('describe_workspace_sek');
  const scope = description.scopes.find(scope => scope.ref === binding.scopeRef);
  assert.deepEqual(scope.topBar, [
    { ...binding, label: { sv: 'Om Sekundanten', en: 'About Sekundanten' } },
    { scopeRef: 'scope:workspace', componentId: 'memos', label: { sv: 'Memon', en: 'Memos' } },
    { scopeRef: 'scope:workspace', componentId: 'ai-requests', label: { sv: 'AI-uppdrag', en: 'AI requests' } },
  ]);
  const component = description.components.find(component => component.id === binding.componentId);
  assert.ok(component);
  assert.equal(component.scope.ref, binding.scopeRef);
  assert.equal(component.kind, 'lessons');
  assert.equal(component.actions.length, 1);
  const [action] = component.actions;
  assert.equal(action.kind, 'read');
  assert.deepEqual(action.args, binding);
  assert.deepEqual(action.inputSchema.required.toSorted(), ['componentId', 'scopeRef']);
  const tools = (await f.sdk.listTools()).tools;
  assert.ok(tools.some(tool => tool.name === action.tool && tool.annotations.readOnlyHint));
  const listing = await f.call(action.tool, action.args);
  assert.equal(listing.ok, true);
  assert.equal(listing.componentId, binding.componentId);
  assert.equal(listing.scopeRef, binding.scopeRef);
  assert.equal(listing.format, 'json');
  assert.ok(listing.content.entries.length >= 3);
  assert.equal(listing.revision, createHash('sha256').update(JSON.stringify(listing.content)).digest('hex'));
  readOnly(component); readOnly(listing);
  const source = await readFile(asset, 'utf8');
  for (const row of listing.content.entries) {
    assert.equal(row.actions.length, 1);
    const read = row.actions[0];
    assert.equal(read.kind, 'read');
    assert.deepEqual(read.args, { ...binding, itemRef: row.ref });
    assert.ok(read.inputSchema.required.every(key => Object.hasOwn(read.args, key)));
    const document = await f.call(read.tool, read.args);
    assert.equal(document.ok, true);
    assert.equal(document.itemRef, row.ref);
    assert.equal(document.scopeRef, binding.scopeRef);
    assert.equal(document.componentId, binding.componentId);
    assert.equal(document.format, 'markdown');
    assert.equal(pointer(document, document.personView.document.titleField), row.label);
    assert.equal(pointer(document, document.personView.document.bodyField), document.body);
    assert.equal(pointer(document, document.personView.document.field), document.content);
    const view = personViewEvidence(document, description);
    assert.equal(view.view, 'document');
    assert.equal(view.document.source, document.content);
    assert.equal(document.content, `## ${document.title}\n\n${document.body}`);
    assert.ok(source.includes(document.content));
    assert.match(document.body, /explain in Swedish/i);
    assert.match(document.body, /paste.*links.*prompt/i);
    assert.equal(document.revision, createHash('sha256').update(document.content).digest('hex'));
    readOnly(document);
  }
  const invalid = await f.call(action.tool, { ...binding, scopeRef: 'scope:other' });
  assert.equal(invalid.ok, false); assert.equal(invalid.effect, 'none');
  assert.equal(invalid.content, undefined);
  assert.deepEqual(description.personTexts.codes[invalid.code], invalid.message);
  const wrongComponent = await f.call(action.tool, { ...binding, componentId: 'other' });
  assert.equal(wrongComponent.ok, false); assert.equal(wrongComponent.content, undefined);
  const missing = await f.call(action.tool, { ...binding, itemRef: 'lesson:absent' });
  assert.equal(missing.ok, false); assert.equal(missing.content, undefined);
  assert.deepEqual(await f.call(action.tool, action.args), listing);
});

for (const options of [{ mode: 'box', route: 'client' }, { mode: 'local', route: 'shell' },
  { mode: 'local', route: 'shell', readOnly: true }, { mode: 'local', route: 'client' }]) {
  test(`service course leaves ${JSON.stringify(options)} unchanged`, async t => {
    const f = await logFixture(t, options);
    const tools = (await f.sdk.listTools()).tools;
    assert.equal(tools.some(tool => tool.name === 'service_course_read_sek'), false);
    if (tools.some(tool => tool.name === 'describe_workspace_sek')) {
      const description = await f.call('describe_workspace_sek');
      assert.equal(description.components.some(component => component.id === binding.componentId), false);
      assert.deepEqual(description.scopes.flatMap(scope => scope.topBar ?? []).map(entry => entry.componentId),
        options.mode === 'box' ? ['memos', 'ai-requests'] : []);
    }
  });
}

const validCourse = '# Fabricated course\n\n## Fabricated section\n\nFabricated body.\n';
const unavailableAssets = [
  ...[undefined, '', '# Broken\n\nNo lesson.', '# Broken\n\n## Empty\n\n']
    .map(content => ({ label: JSON.stringify(content), content })),
  { label: 'oversized file', content: validCourse.padEnd(128 * 1024 + 1, ' ') },
  { label: 'invalid UTF-8', content: Buffer.concat([Buffer.from(validCourse), Buffer.from([0xff])]) },
  { label: 'too many sections', content: '# Fabricated course\n\n' + '## Fabricated section\n\nFabricated body.\n\n'.repeat(33) },
  { label: 'directory', prepare: path => mkdir(path) },
  { label: 'symbolic link', prepare: async path => {
    await writeFile(`${path}.target`, validCourse);
    await symlink(`${path}.target`, path);
  } },
];
for (const { label, content, prepare } of unavailableAssets) {
  test(`unavailable service-course asset gives a visible fault without refusing connection: ${label}`, async t => {
    const { registerServiceCourse } = await import('../dist/service-course.js');
    const temporary = await fixture();
    cleanupAfterTest(t, () => rm(temporary.root, { recursive: true, force: true }));
    const path = join(temporary.root, 'course.md');
    try {
      if (prepare) await prepare(path);
      else if (content !== undefined) await writeFile(path, content);
    } catch (error) {
      if (label !== 'symbolic link' || process.platform !== 'win32' || error.code !== 'EPERM') throw error;
      t.skip('Windows file symlink privilege is unavailable (EPERM)');
      return;
    }
    const server = new McpServer({ name: 'fabricated-course', version: '1' });
    const component = registerServiceCourse(server, path);
    const sdk = new Client({ name: 'fabricated-course-reader', version: '1' });
    cleanupAfterTest(t, () => server.close(), 'close');
    cleanupAfterTest(t, () => sdk.close(), 'close');
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport); await sdk.connect(clientTransport);
    assert.equal(component.state, 'unavailable');
    assert.match(component.stateLabel.en, /could not be read/);
    const reply = (await sdk.callTool({ name: component.actions[0].tool, arguments: binding })).structuredContent;
    assert.equal(reply.ok, false); assert.equal(reply.effect, 'none');
    assert.match(reply.message.en, /could not be read/);
    assert.equal(reply.personView.firstSentence, '/message');
    assert.equal(reply.content, undefined);
    readOnly(reply);
  });
}

test('a changed course is read at the next start, with source, title and body preserved', async t => {
  const { registerServiceCourse } = await import('../dist/service-course.js');
  const temporary = await fixture();
  cleanupAfterTest(t, () => rm(temporary.root, { recursive: true, force: true }));
  const path = join(temporary.root, 'course.md');
  const first = '# Fabricated course\n\n## Fabricated section\n\nFabricated first body.\n';
  const changed = '# Fabricated course\n\n## Changed section\n\nFabricated changed body.\n';
  await writeFile(path, first);
  async function start() {
    const server = new McpServer({ name: 'fabricated-course', version: '1' });
    registerServiceCourse(server, path);
    const sdk = new Client({ name: 'fabricated-reader', version: '1' });
    cleanupAfterTest(t, () => server.close(), 'close');
    cleanupAfterTest(t, () => sdk.close(), 'close');
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport); await sdk.connect(clientTransport);
    return async () => (await sdk.callTool({ name: 'service_course_read_sek',
      arguments: { ...binding, itemRef: 'lesson:1' } })).structuredContent;
  }
  const read = await start(), observed = await read();
  assert.equal(observed.content, first.slice(first.indexOf('## ')));
  await writeFile(path, changed);
  assert.deepEqual(await read(), observed);
  const restarted = await start(), next = await restarted();
  assert.equal(next.title, 'Changed section');
  assert.equal(next.body, 'Fabricated changed body.\n');
  assert.equal(next.content, changed.slice(changed.indexOf('## ')));
  assert.notEqual(next.revision, observed.revision);
});

test('service-course text is packaged as an editable repository asset', async () => {
  const declaration = JSON.parse(await readFile(new URL('../method-manifest.json', import.meta.url)));
  const layout = JSON.parse(await readFile(new URL('../workspace-layout.json', import.meta.url)));
  assert.ok(declaredInputs(declaration, layout).has('assets/service-course/about-sekundanten.md'));
});
