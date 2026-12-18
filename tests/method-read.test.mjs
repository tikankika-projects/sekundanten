import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { loadCatalogue } from '../dist/catalogue.js';
import { createServer } from '../dist/server.js';
import { Diagnostics, FolderLog } from '../dist/diagnostics.js';
import { Workspace } from '../dist/workspace.js';
import { componentFixture, diagnosticFile, credentialEnvironment, cleanupAfterTest, expectedBody, hash, methodReply, checkoutDiagnostics, fixture, rows, snapshot as strictSnapshot, snapshotWithoutCallLog as snapshot } from './helpers.mjs';

const identity = { name: 'sekundanten', version: 'test', build: 'a'.repeat(64) };
const call = (client, name, args = {}) => client.callTool({ name, arguments: args });
async function setup(t, { bound = false, mode = 'local', components = false } = {}) {
  const f = await (components ? componentFixture() : fixture());
  cleanupAfterTest(t, () => server.close(), 'close');
  cleanupAfterTest(t, () => client.close(), 'close');
  cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  const catalogue = await loadCatalogue(f.path);
  let workspace;
  if (bound) {
    // Constructed completed workspace: exercise the real binding and folder checks,
    // with a fixture completion judgement in place of the setup runner.
    const root = await realpath(f.root);
    const folder = join(root, 'workspace');
    await mkdir(join(folder, 'own'), { recursive: true });
    const layout = { folders: ['own'], files: [], scopes: [], components: [{ kind: 'own', folder: 'own' }] };
    const ref = 'workspace:method-read-fixture';
    await writeFile(join(folder, '.sekundanten.json'), JSON.stringify({
      format: 'init-workspace-basis-1', service: 'sek', workspace: ref, mode: 'local', layout,
    }));
    const check = await Workspace.configure(root, layout, async () => ({ ok: true, workspace: ref }));
    await check.bind(folder, ref);
    assert.equal((await check.check()).binding, 'bound');
    workspace = { check, init: { config: { mode, layout } } };
    f.folder = folder;
  }
  const logs = await checkoutDiagnostics(t, 'method-read');
  const server = createServer(catalogue, new Diagnostics(logs), identity, workspace ? { workspace, clientLabel: 'fixture-client' } : undefined);
  const client = new Client({ name: 'method-read-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return { ...f, logs, catalogue, client, server };
}

test('method tools omit output schemas and deliver one complete JSON text block', async t => {
  const f = await setup(t);
  const names = ['support_discover', 'support_prepare', 'method_read_sek'];
  for (const tool of (await f.client.listTools()).tools) {
    assert.ok(names.includes(tool.name));
    assert.equal(Object.hasOwn(tool, 'outputSchema'), false, tool.name);
    const reply = await call(f.client, tool.name, tool.name === 'support_discover' ? {} : { id: 'part', releaseIdentity: f.catalogue.releaseIdentity });
    assert.equal(Object.hasOwn(reply, 'structuredContent'), false, tool.name);
    assert.equal(reply.content.length, 1);
    assert.equal(reply.content[0].type, 'text');
    const value = methodReply(reply);
    const expected = tool.name === 'support_discover' ? f.catalogue.discover() : f.catalogue[tool.name === 'method_read_sek' ? 'read' : 'prepare']('part', f.catalogue.releaseIdentity);
    for (const [key, field] of Object.entries(expected)) assert.deepEqual(value[key], field, key);
  }
});

for (const name of ['support_discover', 'support_prepare', 'method_read_sek']) {
  test(`${name} validates its reply internally without a declared output schema`, async t => {
    const f = await setup(t);
    const action = name === 'support_discover' ? 'discover' : name === 'method_read_sek' ? 'read' : 'prepare';
    const original = f.catalogue[action].bind(f.catalogue);
    f.catalogue[action] = (...args) => ({ ...original(...args), totalBytes: 'invalid' });
    const result=await f.server._registeredTools[name].handler({ id: 'part', releaseIdentity: f.catalogue.releaseIdentity });
    assert.equal(result.isError,true);assert.equal(Object.hasOwn(result,'structuredContent'),false);
    const reply=methodReply(result);assert.equal(reply.ok,false);assert.equal(reply.code,'READ_UNAVAILABLE');assert.equal(reply.effect,'none');
    assert.ok(reply.personTexts.sv);assert.ok(reply.personTexts.en);assert.equal(Object.hasOwn(reply,'texts'),false);
    assert.doesNotMatch(result.content[0].text,/expected number|ZodError|totalBytes/);
  });
}

test('method read returns exactly the requested text with its exact delivery bytes and related ids', async t => {
  const f = await setup(t);
  const tools = (await f.client.listTools()).tools;
  const readTool = tools.find(tool => tool.name === 'method_read_sek');
  const prepareTool = tools.find(tool => tool.name === 'support_prepare');
  assert.deepEqual(readTool.inputSchema, prepareTool.inputSchema, 'Shared method identifiers retain one native schema');
  assert.doesNotMatch(readTool.inputSchema.properties.id.description, /returns.*dependenc/i);
  assert.match(readTool.description, /exactly the one/);
  assert.match(prepareTool.description, /dependenc/);
  for (const tool of [readTool, prepareTool]) {
    assert.match(tool.description, /method_read_sek to read or explain a named method or component the person asks about/);
    assert.match(tool.description, /support_prepare to prepare support for what the person wants to do now/);
  }
  const discovery = methodReply(await call(f.client, 'support_discover'));
  for (const id of ['foundation', 'entry', ...discovery.available.map(method => method.id)]) {
    const delivered = methodReply(await call(f.client, 'support_prepare', { id, releaseIdentity: discovery.releaseIdentity }));
    const read = methodReply(await call(f.client, 'method_read_sek', { id, releaseIdentity: discovery.releaseIdentity }));
    assert.equal(read?.ok, true);
    assert.equal(read.release, delivered.release);
    assert.equal(read.releaseIdentity, delivered.releaseIdentity);
    assert.deepEqual(read.texts, delivered.texts.filter(text => text.id === id));
    assert.equal(read.totalBytes, read.texts[0].bytes);
    assert.deepEqual(read.relatedIds, f.manifest.texts.find(text => text.id === id).dependencies);
    for (const text of read.texts) assert.doesNotMatch(text.body, /Author-only material/);
    if (['foundation', 'entry'].includes(id)) assert.deepEqual(read.texts, discovery.texts.filter(text => text.id === id));
  }
});

for (const name of ['support_prepare', 'method_read_sek']) test(`${name} logs only emitted method bodies for nested component declarations`, async t => {
  const f = await setup(t, { bound: true, components: true });
  for (const id of ['making-content-intelligible', 'examine-a-claim', 'reviewing-and-reworking-text']) {
    const reply = methodReply(await call(f.client, name, { id, releaseIdentity: f.catalogue.releaseIdentity }));
    assert.equal(reply.ok, true); assert.equal(reply.folderLog, 'recorded');
    const expectedIds = id === 'making-content-intelligible' ? ['foundation', 'parent']
      : id === 'examine-a-claim' ? ['foundation', 'parent', 'part']
        : name === 'method_read_sek' ? [id] : ['foundation', 'parent', 'part', id];
    assert.deepEqual(reply.texts.map(text => text.id), expectedIds);
    assert.equal(reply.totalBytes, reply.texts.reduce((bytes, text) => bytes + text.bytes, 0));
    for (const text of reply.texts) {
      const source = f.sources.get(text.id) ?? await readFile(join(f.bundle, `${text.id}.md`), 'utf8');
      assert.equal(text.body, expectedBody(source)); assert.equal(text.sourceSha256, hash(source));
      assert.equal(text.sha256, hash(text.body)); assert.equal(text.bytes, Buffer.byteLength(text.body));
      assert.doesNotMatch(text.body, /DECLARATION_BODY/);
    }
    if (name === 'method_read_sek') assert.deepEqual(reply.relatedIds,
      [...f.manifest.texts.find(text => text.id === id).dependencies, 'entry']);
    const delivery = (await rows(join(f.folder, '_system/logs/delivery.jsonl'))).at(-1);
    assert.equal(delivery.operation, name);
    assert.deepEqual(delivery.texts, reply.texts.map(({ id, version, sha256 }) => ({ id, version, sha256 })));
    assert.equal(delivery.use, name === 'method_read_sek' ? 'shown' : undefined);
    const diagnostic = (await rows(await diagnosticFile(f.logs))).at(-1);
    assert.equal(diagnostic.operation, name);
    assert.deepEqual(diagnostic.prepared, reply.texts.map(({ id, version, sha256, bytes }) => ({ id, version, sha256, bytes })));
  }
});

test('method read without a folder writes only technical diagnostics', async t => {
  const f = await setup(t);
  const before = await snapshot(f.root);
  const read = methodReply(await call(f.client, 'method_read_sek', { id: 'part', releaseIdentity: f.catalogue.releaseIdentity }));
  assert.equal(read?.ok, true);
  assert.equal(read.folderLog, undefined);
  assert.equal(read.diagnostics.status, 'recorded');
  assert.deepEqual(await snapshot(f.root), before);
  const diagnostic = await rows(await diagnosticFile(f.logs));
  assert.equal(diagnostic.length, 1);
  assert.equal(diagnostic[0].operation, 'method_read_sek');
  assert.deepEqual(diagnostic[0].prepared, read.texts.map(({ id, version, sha256, bytes }) => ({ id, version, sha256, bytes })));
});

test('method read in bound local mode appends one shown row and changes no other folder file', async t => {
  const f = await setup(t, { bound: true });
  const before = await snapshot(f.folder);
  const read = methodReply(await call(f.client, 'method_read_sek', { id: 'part', releaseIdentity: f.catalogue.releaseIdentity }));
  assert.equal(read?.ok, true);
  assert.equal(read.folderLog, 'recorded');
  assert.deepEqual(read.texts.map(text => text.id), ['part']);
  assert.deepEqual(read.relatedIds, ['parent']);
  const path = join(f.folder, '_system/logs/delivery.jsonl');
  const shown = await rows(path);
  assert.equal(shown.length, 1);
  assert.deepEqual(shown[0], {
    timestamp: shown[0].timestamp, requestId: read.requestId, operation: 'method_read_sek',
    releaseIdentity: read.releaseIdentity, texts: read.texts.map(({ id, version, sha256 }) => ({ id, version, sha256 })), use: 'shown',
  });
  const after = await snapshot(f.folder);
  assert.deepEqual(after.filter(([path]) => path !== '_system' && !path.startsWith('_system/')), before);
  assert.deepEqual(await readdir(join(f.folder, '_system')), ['logs']);
  assert.deepEqual((await readdir(join(f.folder, '_system/logs'))).filter(name => !/^calls(?:\.1)?\.jsonl$/.test(name)), ['delivery.jsonl']);
  const prefix = await readFile(path, 'utf8');
  const prepared = methodReply(await call(f.client, 'support_prepare', { id: 'part', releaseIdentity: read.releaseIdentity }));
  assert.equal(prepared.folderLog, 'recorded');
  const all = await rows(path);
  assert.equal(all.length, 2);
  assert.equal((await readFile(path, 'utf8')).startsWith(prefix), true);
  assert.deepEqual(Object.keys(all[1]), ['timestamp', 'requestId', 'operation', 'releaseIdentity', 'texts']);
  assert.equal(all[1].operation, 'support_prepare');
  assert.deepEqual(all[0].texts.map(text => text.id), ['part']);
  assert.deepEqual(all[1].texts.map(text => text.id), ['foundation', 'parent', 'part']);
});

for (const assertion of ['listed', 'callable', 'writes only delivery and diagnostics']) {
  test(`method read in box mode: ${assertion}`, async t => {
    const f = await setup(t, { bound: true, mode: 'box' });
    const before = await snapshot(f.root);
    const tools = (await f.client.listTools()).tools;
    const result = await call(f.client, 'method_read_sek', { id: 'part', releaseIdentity: f.catalogue.releaseIdentity });
    if (assertion === 'listed') assert.equal(tools.some(tool => tool.name === 'method_read_sek'), true);
    const read = methodReply(result);
    if (assertion === 'callable') {
      assert.equal(read.ok, true);
      assert.deepEqual(read.texts, f.catalogue.read('part', f.catalogue.releaseIdentity).texts);
    }
    if (assertion === 'writes only delivery and diagnostics') {
      const after = await snapshot(f.root);
      const additions = ['workspace/_system', 'workspace/_system/logs', 'workspace/_system/logs/delivery.jsonl'];
      assert.deepEqual(after.filter(([path]) => !additions.includes(path)), before);
      assert.deepEqual(after.filter(([path]) => additions.includes(path)).map(([path]) => path), additions);
      const shown = await rows(join(f.folder, '_system/logs/delivery.jsonl'));
      assert.equal(shown.length, 1); assert.equal(shown[0].requestId, read.requestId); assert.equal(shown[0].use, 'shown');
      assert.equal(read.folderLog, 'recorded');
      const diagnostics = await rows(await diagnosticFile(f.logs));
      assert.equal(diagnostics.length, 1); assert.equal(diagnostics[0].operation, 'method_read_sek');
    }
  });
}

for (const hint of ['readOnlyHint', 'idempotentHint']) {
  test(`method read declares ${hint} false`, async t => {
    const f = await setup(t);
    const tool = (await f.client.listTools()).tools.find(tool => tool.name === 'method_read_sek');
    assert.equal(tool.annotations[hint], false);
    assert.equal(tool.annotations.destructiveHint, false);
    assert.equal(tool.annotations.openWorldHint, false);
  });
}

for (const [id, release, code] of [['PRIVATE-UNKNOWN-ID', undefined, 'UNKNOWN_METHOD'], ['part', 'PRIVATE-STALE-RELEASE', 'RELEASE_MISMATCH'], ['blocked', undefined, 'METHOD_UNAVAILABLE']]) {
  test(`method read refuses ${code} without echo or folder writes`, async t => {
    const f = await setup(t, { bound: true });
    const before = await snapshot(f.folder);
    const result = await call(f.client, 'method_read_sek', { id, releaseIdentity: release ?? f.catalogue.releaseIdentity });
    assert.equal(result.isError, true);
    assert.equal(methodReply(result)?.code, code);
    assert.equal(methodReply(result).effect, 'none');
    if (code !== 'METHOD_UNAVAILABLE') {
      assert.equal(typeof methodReply(result).personTexts?.sv, 'string');
      assert.equal(typeof methodReply(result).personTexts?.en, 'string');
      assert.equal(methodReply(result).personView.firstSentence, '/personTexts');
    }
    if (code === 'RELEASE_MISMATCH') {
      assert.match(methodReply(result).personTexts.en, /request does not match the one running/);
      assert.match(methodReply(result).personTexts.en, /Nothing was done/);
      assert.match(methodReply(result).personTexts.sv, /Inget gjordes/);
    }
    assert.equal(methodReply(result).texts, undefined);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE-/);
    assert.deepEqual(await snapshot(f.folder), before);
    const diagnostic = await rows(await diagnosticFile(f.logs));
    assert.equal(diagnostic[0].outcome, code);
    assert.deepEqual(diagnostic[0].prepared, []);
    assert.doesNotMatch(JSON.stringify(diagnostic), /PRIVATE-/);
  });
}

test('method read is available in the start summary and has two required inputs and an optional course', async t => {
  const f = await setup(t, { bound: true });
  const tool = (await f.client.listTools()).tools.find(tool => tool.name === 'method_read_sek');
  assert.ok(tool);
  assert.deepEqual(Object.keys(tool.inputSchema.properties), ['id', 'releaseIdentity', 'course']);
  assert.deepEqual(tool.inputSchema.required, ['id', 'releaseIdentity']);
  assert.equal(tool.inputSchema.additionalProperties, false);
  const start = (await call(f.client, 'sekundanten_start')).structuredContent;
  assert.equal(start.tools.method_read_sek, 'available');
  const before = await snapshot(f.folder);
  for (const args of [{ id: 'part' }, { id: 'part', releaseIdentity: f.catalogue.releaseIdentity, content: 'PRIVATE-EXTRA' }]) {
    assert.equal((await call(f.client, 'method_read_sek', args)).isError, true);
  }
  assert.deepEqual(await snapshot(f.folder), before);
});

test('folder log accepts old delivery rows unchanged alongside strictly marked shown rows', async t => {
  const f = await setup(t);
  const log = new FolderLog();
  const row = { timestamp: new Date().toISOString(), requestId: randomUUID(), operation: 'support_prepare',
    releaseIdentity: f.catalogue.releaseIdentity, texts: [{ id: 'part', version: '1.0.0', sha256: 'b'.repeat(64) }] };
  assert.equal(await log.append({ path: f.root, identity: await lstat(f.root, { bigint: true }) }, row), 'recorded');
  const path = join(f.root, '_system/logs/delivery.jsonl');
  const original = await readFile(path, 'utf8');
  assert.deepEqual(JSON.parse(original), row);
  const shown = { ...row, operation: 'method_read_sek', use: 'shown' };
  assert.equal(await log.append({ path: f.root, identity: await lstat(f.root, { bigint: true }) }, shown), 'recorded');
  assert.equal(await readFile(path, 'utf8'), original + JSON.stringify(shown) + '\n');
  assert.equal(await log.append({ path: f.root, identity: await lstat(f.root, { bigint: true }) }, { ...row, operation: 'method_read_sek' }), 'unavailable');
  assert.equal(await log.append({ path: f.root, identity: await lstat(f.root, { bigint: true }) }, { ...row, use: 'shown' }), 'unavailable');
});

for (const profile of ['box', 'making-content-intelligible', 'reviewing-and-reworking-text']) {
  test(`method read ${profile === 'box' ? 'refuses' : 'works'} over stdio in ${profile} without a folder`, async t => {
    const f = await setup(t);
    const logs = await checkoutDiagnostics(t, 'method-read-stdio');
    const source = join(await realpath(f.root), 'selected.md');
    await writeFile(source, 'Fabricated selected content.');
    const args = profile === 'box' ? ['--bundle', resolve('method-manifest.json'), '--mode', 'box', '--client-label', 'fixture-box']
      : ['--experiment', profile, ...(profile === 'making-content-intelligible' ? ['--source', source, '--source-origin', 'Fabricated source'] : [])];
    const client = new Client({ name: 'method-read-stdio-test', version: '1' });
    cleanupAfterTest(t, () => client.close(), 'close');
    await client.connect(new StdioClientTransport({ command: process.execPath,
      args: [resolve('dist/index.js'), ...args, '--log-dir', logs], cwd: process.cwd(), stderr: 'pipe',
      env: { ...process.env, ...await credentialEnvironment(t), SEKUNDANTEN_STATE_DIR: join(f.root, 'state') },
    }));
    if (profile === 'box') {
      const before = await snapshot(f.root);
      const tools = (await client.listTools()).tools;
      const catalogue = await loadCatalogue('method-manifest.json');
      const result = await call(client, 'method_read_sek', { id: 'foundation', releaseIdentity: catalogue.releaseIdentity });
      assert.equal(tools.some(tool => tool.name === 'method_read_sek'), true);
      assert.equal(result.isError, true);
      const read = methodReply(result);
      assert.equal(read.code, 'NOT_INITIALISED'); assert.equal(read.effect, 'none');
      assert.equal(Object.hasOwn(read, 'texts'), false); assert.equal(Object.hasOwn(read, 'folderLog'), false);
      assert.deepEqual(await snapshot(f.root), before);
      const diagnostics = await rows(await diagnosticFile(logs));
      assert.equal(diagnostics.length, 1); assert.equal(diagnostics[0].outcome, 'NOT_INITIALISED');
      assert.deepEqual(diagnostics[0].prepared, []);
      return;
    }
    assert.ok((await client.listTools()).tools.some(tool => tool.name === 'method_read_sek'));
    const manifest = profile === 'making-content-intelligible' ? 'experiment-manifest.json' : 'reviewing-text-experiment-manifest.json';
    const catalogue = await loadCatalogue(manifest, profile);
    const read = methodReply(await call(client, 'method_read_sek', { id: 'foundation', releaseIdentity: catalogue.releaseIdentity }));
    assert.equal(read.ok, true);
    assert.deepEqual(read.texts, catalogue.prepare('foundation', catalogue.releaseIdentity).texts);
    assert.equal(read.folderLog, undefined);
    assert.equal(read.selectedContent, undefined);
    assert.equal(read.diagnostics.status, 'recorded');
  });
}
