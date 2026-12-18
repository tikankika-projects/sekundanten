import { expectedActionForm } from './field-labels.mjs';
import { shellObserver } from './shell-observer.mjs';
import { cleanupAfterTest } from './helpers.mjs';
import { fixtureTemporaryParent } from '../tools/fixture-directory.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { lstat, mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { loadCatalogue } from '../dist/catalogue.js';
import { Diagnostics } from '../dist/diagnostics.js';
import { createServer } from '../dist/server.js';
import { Workspace } from '../dist/workspace.js';
import { WorkspaceInit } from '../dist/init-workspace.js';
import { OwnWorkStore } from '../dist/own-work-store.js';
import { workspaceReadRef } from '../dist/workspace-read.js';
import { validAddReceipt, addReceiptChecks } from './contract-processes/amendment029.mjs';
import { checkoutDiagnostics, credentialEnvironment } from './helpers.mjs';

const call = async (client, name, args = {}) => (await client.callTool({ name, arguments: args })).structuredContent;
test('family imports retain unscanned receipts across real stdio restart and ordinary launches accept new imports', async t => {
  const clients = [];
  cleanupAfterTest(t, () => Promise.all(clients.map(client => client.close())), 'close');
  const parent = await realpath(await mkdtemp(join(await fixtureTemporaryParent(), 'sek-add-live-')));
  cleanupAfterTest(t, () => rm(parent, { recursive: true, force: true }));
  const root = join(parent, 'study');
  const logs = await checkoutDiagnostics(t, 'add-live'), credential = await credentialEnvironment(t);
  async function connect(mode = 'local', route = 'client') {
    const client = new Client({ name: 'fabricated-add-proof', version: '1' });
    const transport = new StdioClientTransport({ command: process.execPath, cwd: process.cwd(), stderr: 'pipe',
      args: [resolve('dist/index.js'), '--mode', mode, '--client-label', 'fixture-import', '--bundle', resolve('method-manifest.json'), '--workspace-parent', parent,
        '--log-dir', logs, '--add-hash-limit', '1', '--route', route],
      env: { ...process.env, ...credential, HOME: join(parent, 'home'), SEKUNDANTEN_STATE_DIR: join(parent, 'state'), NOVA_PROFILE: 'production', NOVA_GATE: 'absent', NOVA_DATA_CLASS: 'real' } });
    clients.push(client);
    await client.connect(transport);
    return client;
  }
  await mkdir(join(parent, 'home'));
  const first = await connect();
  const before = await call(first, 'material_add_sek', {});
  assert.equal(before.code, 'PS_NOT_READY');
  const asked = await call(first, 'init_workspace_sek', { location: root });
  assert.equal(asked.code, 'NEEDS_CONFIRMATION');
  const created = await call(first, 'init_workspace_sek', { location: root, confirm: asked.confirmation.token });
  assert.equal(created.ok, true);
  const observer = await connect('local', 'shell');
  const describe = await call(observer, 'describe_workspace_sek');
  const firstStarted = await call(first, 'sekundanten_start');
  assert.equal(describe.hashLimit, 1);
  assert.equal(Object.hasOwn(describe, 'runProfile'), false);
  const component = describe.components.find(component => component.kind === 'inbox');
  const addTool = (await first.listTools()).tools.find(tool => tool.name === 'material_add_sek');
  assert.deepEqual(component.operations, [{ name: 'material.add', kind: 'operation', label: { sv: 'Lägg till material', en: 'Add material' }, tool: 'material_add_sek', fieldValueLabels: { encoding: { base64: { sv: 'Base64', en: 'Base64' }, 'utf-8': { sv: 'UTF-8-text', en: 'UTF-8 text' } }, '/source/kind': { own: { sv: 'Mitt eget material', en: 'My own material' }, excerpt: { sv: 'Utdrag ur en källa', en: 'Excerpt from a source' } } }, ...expectedActionForm(addTool.inputSchema, 'material_add_sek') }]);
  assert.equal(component.addedFiles.nativeOwnWork, false);
  assert.equal(describe.importedFileMarking.scan, 'unscanned');
  assert.equal((await call(first, 'material_add_sek', { operationId: 'bad' })).workspace, created.workspace.ref);
  const bytes = Buffer.from([0, 255, 13, 10, 239, 187, 191]);
  const request = { operationId: randomUUID(), under: component.addTarget, name: 'Binary.bin',
    content: bytes.toString('base64'), mediaType: 'application/octet-stream' };
  const saved = await call(first, 'material_add_sek', request);
  assert.equal(saved.ok, true);
  const checks = addReceiptChecks(describe);
  checks.observeConfirmation(saved.receipt, request);
  assert.deepEqual(saved.receipt.changes, { mediaType: request.mediaType });
  assert.equal(validAddReceipt(saved.receipt, describe, request, true).valid, true);
  assert.equal(checks.validReceipt(saved.receipt, request).valid, true);
  const native = await call(first, 'own_work_list', { workspaceId: created.workspace.ref });
  assert.deepEqual(native.documents, []);
  await first.close();
  const second = await connect();
  const production = await call(second, 'sekundanten_start');
  assert.equal(Object.hasOwn(await call(observer, 'describe_workspace_sek'), 'runProfile'), false);
  assert.equal(Object.hasOwn(production, 'runProfile'), false);
  assert.notEqual(production.instance, firstStarted.instance);
  const replay = await call(second, 'material_add_sek', request);
  assert.deepEqual(replay.receipt, saved.receipt);
  assert.equal(checks.validReceipt(replay.receipt).valid, true);
  assert.equal(replay.instance, production.instance);
  const looked = await call(second, 'operation_lookup_sek', { operationId: request.operationId });
  assert.deepEqual(looked.receipt, saved.receipt);
  assert.equal(checks.validLookupReply(looked).valid, true);
  assert.equal(looked.receipt.scan, 'unscanned');
  const read = await call(second, 'file_read_sek', { ref: saved.receipt.ref });
  assert.deepEqual(Buffer.from(read.content, read.encoding === 'base64' ? 'base64' : 'utf8'), bytes);
  const box = await connect('box');
  for (const client of [second, box]) {
    assert.equal((await call(client === box ? box : observer, 'describe_workspace_sek')).importedFileMarking.scan, 'unscanned');
    const tree = await call(client, 'workspace_tree_sek', { under: component.addTarget });
    const entry = tree.entries.find(entry => entry.ref === saved.receipt.ref);
    assert.equal(entry.scan, 'unscanned');
    assert.equal(Object.hasOwn(entry, 'runProfile'), false);
    for (const tool of ['file_read_sek', 'workspace_file_sek']) {
      const marked = await call(client, tool, { ref: saved.receipt.ref, range: { offset: 0, length: 1 } });
      assert.equal(marked.scan, 'unscanned');
      assert.equal(Object.hasOwn(marked, 'runProfile'), false);
    }
  }
  await box.close();
  const next = await call(second, 'material_add_sek', { ...request, operationId: randomUUID() });
  assert.equal(next.ok, true);
  assert.equal(next.receipt.scan, 'unscanned');
  assert.notEqual(next.receipt.ref, saved.receipt.ref);
  const refusedRequest = { ...request, operationId: randomUUID(), mediaType: 'application/x-fabricated' };
  const refused = await call(second, 'material_add_sek', refusedRequest);
  assert.equal(refused.code, 'UNSUPPORTED_FORMAT');
  assert.deepEqual((await call(second, 'operation_lookup_sek', { operationId: refusedRequest.operationId })).receipt, refused.receipt);
  await second.close();
  const third = await connect();
  assert.deepEqual((await call(third, 'material_add_sek', refusedRequest)).receipt, refused.receipt);
  assert.equal((await call(third, 'operation_lookup_sek', { operationId: randomUUID() })).code, 'NOT_FOUND');
  await third.close();
});

test('the removed developer mode is rejected and the independent hash limit stays bounded', async t => {
  const parent = await realpath(await mkdtemp(join(await fixtureTemporaryParent(), 'sek-add-options-')));
  cleanupAfterTest(t, () => rm(parent, { recursive: true, force: true }));
  const env = { ...process.env, HOME: parent, SEKUNDANTEN_STATE_DIR: join(parent, 'state') };
  for (const options of [['--developer-fabricated'], ...['-1', '1048577', '1.5', 'fabricated'].map(value => [`--add-hash-limit=${value}`])]) {
    await assert.rejects(promisify(execFile)(process.execPath,
      [resolve('dist/index.js'), '--log-dir', await checkoutDiagnostics(t, 'add-options'), ...options],
      { cwd: process.cwd(), env }), error => {
        assert.equal(error.code, 1);
        assert.equal(error.stdout, '');
        assert.match(error.stderr, options[0] === '--developer-fabricated' ? /^START_FAILED:/ : /INCOMPATIBLE_OPTIONS/);
        return true;
      });
  }
  await assert.rejects(lstat(join(parent, 'state')), { code: 'ENOENT' });
});

test('imports use the verified inbox beside a distinct recorded own folder and recheck layout mismatch', async t => {
  const parent = await realpath(await mkdtemp(join(await fixtureTemporaryParent(), 'sek-add-routing-')));
  cleanupAfterTest(t, () => server.close(), 'close'); cleanupAfterTest(t, () => sdk.close(), 'close'); cleanupAfterTest(t, () => rm(parent, { recursive: true, force: true }));
  const root = join(parent, 'study'), own = 'Chosen own material';
  const init = await WorkspaceInit.configure(process.cwd(), parent, 'test', { stateDir: join(parent, 'state') });
  init.config.layout.folders = init.config.layout.folders.map(folder => folder === 'Eget material' ? own : folder);
  init.config.layout.components = init.config.layout.components.map(component => component.kind === 'own' ? { ...component, folder: own } : component);
  const declared = structuredClone(init.config.layout);
  const check = await Workspace.configure(parent, declared, location => init.describe(location));
  const catalogue = await loadCatalogue('method-manifest.json');
  const server = createServer(catalogue, new Diagnostics(await checkoutDiagnostics(t, 'add-routing')),
    { name: 'sekundanten', version: 'test', build: 'a'.repeat(64) }, { workspace: { check, init } });
  const sdk = new Client({ name: 'fabricated-add-routing', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport); await sdk.connect(clientTransport);

  const asked = await call(sdk, 'init_workspace_sek', { location: root });
  const created = await call(sdk, 'init_workspace_sek', { location: root, confirm: asked.confirmation.token });
  assert.equal(created.ok, true);
  const observer = await shellObserver(t, catalogue, new Diagnostics(await checkoutDiagnostics(t, 'add-routing-observer')),
    { name: 'sekundanten', version: 'test', build: 'a'.repeat(64) }, { check, init });
  const component = (await observer.describe()).components.find(component => component.kind === 'inbox');
  assert.equal(component.folder, 'Osorterat');
  assert.equal(component.addTarget, workspaceReadRef('Osorterat'));
  const request = { operationId: randomUUID(), under: component.addTarget, name: 'Fabricated.txt',
    mediaType: 'text/plain', content: Buffer.from('Fabricated import.').toString('base64') };
  const original = OwnWorkStore.connectFolder, connections = [];
  OwnWorkStore.connectFolder = async function(...args) { connections.push(args); return original.apply(this, args); };
  try {
    const saved = await call(sdk, 'material_add_sek', request);
    assert.equal(saved.ok, true);
    assert.equal(saved.receipt.ref, workspaceReadRef(`Osorterat/${saved.receipt.name}`));
    assert.equal(await readFile(join(root, 'Osorterat', saved.receipt.name), 'utf8'), 'Fabricated import.');
    assert.deepEqual((await call(sdk, 'operation_lookup_sek', { operationId: request.operationId })).receipt, saved.receipt);
    assert.deepEqual(connections, [
      [root, 'Osorterat', created.workspace.ref, undefined, { route: 'client', client: 'fabricated-add-routing' }, { readOnly: false }],
      [root, own, created.workspace.ref, undefined, { route: 'client', client: 'fabricated-add-routing' }, { readOnly: false }],
    ]);
    await assert.rejects(lstat(join(root, 'Eget material')), { code: 'ENOENT' });
    const recordPath = join(root, '_system/own-work/material', `${request.operationId}.json`);
    const record = await readFile(recordPath);
    // A changed declaration refuses new adds while historical receipt lookup stays read-only.
    declared.folders = declared.folders.map(folder => folder === own ? 'Eget material' : folder);
    declared.components = declared.components.map(component => component.kind === 'own' ? { ...component, folder: 'Eget material' } : component);
    const refused = await call(sdk, 'material_add_sek', request);
    assert.equal(refused.code, 'UNAVAILABLE');
    assert.equal(refused.reason.code, 'WORKSPACE_LAYOUT_MISMATCH');
    assert.equal(refused.effect, 'none');
    assert.equal(Object.hasOwn(refused, 'receipt'), false);
    assert.deepEqual((await call(sdk, 'operation_lookup_sek', { operationId: request.operationId })).receipt, saved.receipt);
    assert.equal(connections.length, 2);
    assert.deepEqual(await readFile(recordPath), record);
    assert.equal(await readFile(join(root, 'Osorterat', saved.receipt.name), 'utf8'), 'Fabricated import.');
  } finally { OwnWorkStore.connectFolder = original; }
});

test('a real process killed mid-import names the possibly incomplete file on replay and lookup', { skip: process.platform === 'win32' }, async t => {
  const { temporaryDirectory, cleanupAfterTest } = await import('./helpers.mjs');
  const { writeFile } = await import('node:fs/promises');
  const { pathToFileURL } = await import('node:url');
  const parent = await temporaryDirectory(t, 'sek-import-kill-'), root = join(parent, 'study'), state = join(parent, 'state');
  const init = await WorkspaceInit.configure(process.cwd(), parent, 'test', { stateDir: state });
  const made = await init.run({ location: root }, { askHost: async () => 'accept' });
  assert.equal(made.ok, true);
  const logs = await checkoutDiagnostics(t, 'import-kill-'), preload = join(parent, 'kill-import.mjs');
  await writeFile(preload, `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const open = fs.promises.open;
    fs.promises.open = async (path, ...args) => {
      const handle = await open(path, ...args);
      if (String(path).endsWith('/Bild.txt')) {
        handle.writeFile = async bytes => {
          await handle.write(bytes.subarray(0, 10)); await handle.sync();
          process.kill(process.pid, 'SIGKILL');
          await new Promise(() => {});
        };
      }
      return handle;
    };
    syncBuiltinESMExports();
  `);
  const routeCredential = await credentialEnvironment(t);
  async function connect(kill = false, route = 'client') {
    const client = new Client({ name: 'interrupted-import-test', version: '1' });
    cleanupAfterTest(t, () => client.close(), 'close');
    const transport = new StdioClientTransport({ command: process.execPath,
      args: [...kill ? ['--import', pathToFileURL(preload).href] : [], resolve('dist/index.js'), '--route', route, '--client-label', 'interrupted-import', '--bundle', resolve('method-manifest.json'), '--workspace-parent', parent, '--log-dir', logs],
      env: { ...process.env, ...routeCredential, SEKUNDANTEN_STATE_DIR: state }, stderr: 'pipe' });
    transport.stderr.on('data', () => {}); await client.connect(transport); return client;
  }
  const first = await connect(true);
  const under = workspaceReadRef('Osorterat');
  const request = { operationId: randomUUID(), under, name: 'Bild.txt', mediaType: 'text/plain', content: Buffer.from('Fabricated complete import text.\n').toString('base64') };
  await assert.rejects(call(first, 'material_add_sek', request));
  const path = join(root, 'Osorterat/Bild.txt'), partial = await readFile(path);
  assert.equal(partial.length, 10);
  const stranger = await connect(false, 'shell');
  const foreignBusy = await call(stranger, 'material_add_sek', { ...request, operationId: randomUUID() });
  assert.equal(foreignBusy.code, 'BUSY'); assert.equal(foreignBusy.blockingOperationId, undefined);
  await stranger.close();
  const second = await connect();
  const ownBusy = await call(second, 'material_add_sek', { ...request, operationId: randomUUID() });
  assert.equal(ownBusy.code, 'BUSY'); assert.equal(ownBusy.blockingOperationId, request.operationId);
  for (const reply of [await call(second, 'material_add_sek', request), await call(second, 'operation_lookup_sek', { operationId: request.operationId })]) {
    assert.equal(reply.effect, 'unknown');
    assert.match(reply.personTexts.sv, /Bild\.txt.*ofullständig/s);
    assert.match(reply.personTexts.en, /Bild\.txt.*incomplete/s);
    assert.match(reply.personTexts.en, /original/);
    assert.equal(reply.personView.firstSentence, '/personTexts');
  }
  assert.deepEqual(await readFile(path), partial);
  // Follow the supplied action with a new id; the partial original stays untouched.
  const saved = await call(second, 'material_add_sek', { ...request, operationId: randomUUID() });
  assert.equal(saved.receipt.outcome, 'confirmed'); assert.notEqual(saved.receipt.name, 'Bild.txt');
  assert.deepEqual(await readFile(join(root, 'Osorterat', saved.receipt.name)), Buffer.from(request.content, 'base64'));
  assert.deepEqual(await readFile(path), partial);
});
