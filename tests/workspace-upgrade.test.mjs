import { shellObserver } from './shell-observer.mjs';
import { testTime } from './time.mjs';
import { cleanupAfterTest } from './helpers.mjs';
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { WorkspaceInit } from '../dist/init-workspace.js';
import { Workspace } from '../dist/workspace.js';
import { createServer } from '../dist/server.js';
import { loadCatalogue } from '../dist/catalogue.js';
import { Diagnostics } from '../dist/diagnostics.js';
import { checkoutDiagnostics, fixture, rows, snapshot as strictSnapshot, snapshotWithoutCallLog as snapshot } from './helpers.mjs';
import { workspaceReadRef } from '../dist/workspace-read.js';
import { validManifest } from '../vendor/ps-metadata-001/metadata.mjs';
import { setTimeout as pause } from 'node:timers/promises';

async function setup(t, host) {
  const f = await fixture(); f.root = await realpath(f.root); cleanupAfterTest(t, () => server.close(), 'close'); cleanupAfterTest(t, () => sdk.close(), 'close'); cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  const root = join(f.root, 'study'), stateDir = join(f.root, 'state');
  const old = await WorkspaceInit.configure(process.cwd(), f.root, 'recorded-version', { stateDir });
  old.config.layout.folders = old.config.layout.folders.filter(folder => folder !== 'Osorterat');
  delete old.config.layout.inbox;
  const made = await old.run({ location: root }, { askHost: async () => 'accept' });
  assert.equal(made.ok, true, JSON.stringify(made));
  await writeFile(join(root, 'Eget material', 'Fabricated.txt'), 'Fabricated own bytes.\r\n');
  const init = await WorkspaceInit.configure(process.cwd(), f.root, 'running-version', { stateDir });
  const check = await Workspace.configure(f.root, init.config.layout, path => init.describe(path));
  await check.bind(root, made.workspace.ref);
  const catalogue = await loadCatalogue(f.path);
  const server = createServer(catalogue, new Diagnostics(await checkoutDiagnostics(t, 'upgrade')),
    { name: 'sekundanten', version: 'running-version', build: 'a'.repeat(64) }, { workspace: { init, check } });
  const sdk = new Client({ name: 'fabricated-upgrade', version: '1' }, host ? { capabilities: { elicitation: { form: {} } } } : undefined);
  if (host) sdk.setRequestHandler(ElicitRequestSchema, host);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport); await sdk.connect(clientTransport);
  const observer = await shellObserver(t, catalogue, new Diagnostics(await checkoutDiagnostics(t, 'upgrade-observer')),
    { name: 'sekundanten', version: 'running-version', build: 'a'.repeat(64) }, { init, check });
  const call = async (name, args = {}) => {
    const result = await sdk.callTool({ name, arguments: args });
    assert.doesNotMatch(JSON.stringify(result), new RegExp(f.root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    return result.structuredContent;
  };
  return { root, stateDir, init, check, call, sdk, bundlePath: f.path, describe: observer.describe };
}

test('upgrade writes a missing method manifest, keeps existing copy ids, and tolerates publication failure', async t => {
  const f = await setup(t), path = join(f.root, '_system/ps-manifest.json');
  await rm(path);
  const asked = await f.call('upgrade_workspace_sek');
  assert.equal((await f.call('upgrade_workspace_sek', { confirm: asked.confirmation.token })).ok, true);
  const bytes = await readFile(path), manifest = JSON.parse(bytes);
  assert.equal(validManifest(manifest).valid, true);
  assert.deepEqual(manifest.files.map(file => file.path), f.init.config.layout.files.map(file => file.path));
  assert.equal((await f.call('upgrade_workspace_sek')).alreadyUpgraded, true);
  assert.deepEqual(await readFile(path), bytes);
  await rm(path);
  const repeat = await f.call('upgrade_workspace_sek');
  assert.equal(repeat.alreadyUpgraded, true); assert.equal(Object.hasOwn(repeat, 'metadataWarning'), false);
  await assert.rejects(readFile(path), { code: 'ENOENT' });
  const failed = await setup(t), blocked = join(failed.root, '_system/ps-manifest.json');
  await rm(blocked); await mkdir(blocked);
  const proposal = await failed.call('upgrade_workspace_sek');
  const result = await failed.call('upgrade_workspace_sek', { confirm: proposal.confirmation.token });
  assert.equal(result.ok, true); assert.equal(result.metadataWarning, 'METHOD_MANIFEST_UNAVAILABLE');
  const deadline = Date.now() + testTime(5000);
  for (;;) {
    const lines = await rows(join(failed.root, '_system/logs/calls.jsonl'), { completeLinesOnly: true });
    if (lines.some(line => line.tool === 'upgrade_workspace_sek' && line.code === 'METHOD_MANIFEST_UNAVAILABLE' && line.outcome === 'ok')) break;
    assert.ok(Date.now() < deadline, 'The successful upgrade must log its metadata warning'); await pause(10);
  }
});

test('upgrade alone adds the empty inbox and changes only the marker folders after a single-use yes', async t => {
  const f = await setup(t);
  const before = await snapshot(f.root), state = await strictSnapshot(f.stateDir);
  const marker = await readFile(join(f.root, '.sekundanten.json'), 'utf8');
  const tools = (await f.sdk.listTools()).tools;
  assert.deepEqual(tools.find(tool => tool.name === 'upgrade_workspace_sek').annotations,
    { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false });
  const described = await f.describe();
  const inbox = described.components.find(component => component.kind === 'inbox');
  assert.equal(inbox.addTarget, workspaceReadRef('Osorterat'));
  assert.equal(inbox.state, 'missing');
  assert.equal(described.scopes[0].operations.some(operation => operation.name === 'upgrade_workspace_sek'), false);
  assert.ok((await f.sdk.listTools()).tools.some(tool => tool.name === 'upgrade_workspace_sek'));
  // Repeated init is separately path-bearing; it must not upgrade.
  assert.equal((await f.init.run({ location: f.root })).alreadyInitialised, true);
  assert.deepEqual(await snapshot(f.root), before);
  assert.equal((await f.call('upgrade_workspace_sek', { root: 'Fabricated' })).code, 'INVALID_INPUT');
  assert.equal((await f.call('upgrade_workspace_sek', { confirm: true })).code, 'CONFIRMATION_TOKEN_REQUIRED');
  assert.equal((await f.call('upgrade_workspace_sek', { confirm: false })).code, 'DECLINED');
  const asked = await f.call('upgrade_workspace_sek');
  assert.equal(asked.code, 'NEEDS_CONFIRMATION');
  assert.deepEqual(await snapshot(f.root), before);
  const other = await WorkspaceInit.configure(process.cwd(), f.init.config.allowedRoot, 'running-version', { stateDir: f.stateDir });
  assert.equal((await other.upgrade(f.root, { confirm: asked.confirmation.token })).code, 'CONFIRMATION_INVALID');
  const reply = await f.call('upgrade_workspace_sek', { confirm: asked.confirmation.token });
  assert.equal(reply.ok, true); assert.equal(reply.confirmedBy, 'token');
  const event = JSON.parse(await readFile(join(f.root, '_system/logs/events.jsonl'), 'utf8'));
  assert.equal(event.route, 'upgrade_workspace_sek'); assert.equal(event.kind, 'setup');
  assert.deepEqual(reply.created, ['Osorterat']); assert.deepEqual(await readdir(join(f.root, 'Osorterat')), []);
  const after = await snapshot(f.root);
  for (const [path, bytes] of before) if (path !== '.sekundanten.json') assert.deepEqual(after.find(entry => entry[0] === path), [path, bytes]);
  const changed = await readFile(join(f.root, '.sekundanten.json'), 'utf8');
  const expected = JSON.parse(marker); expected.layout.folders.push('Osorterat');
  assert.deepEqual(JSON.parse(changed), expected);
  assert.equal(changed.replace(',"Osorterat"]', ']'), marker, 'Only the recorded folder insertion changes marker bytes.');
  assert.deepEqual(after.map(([path]) => path), [...new Set([...before.map(([path]) => path), 'Osorterat', '_system', '_system/logs', '_system/logs/events.jsonl'])].sort());
  assert.deepEqual(await strictSnapshot(f.stateDir), state);
  assert.equal((await f.check.check()).binding, 'bound');
  // Consume the token before the already-upgraded shortcut as well.
  assert.equal((await f.call('upgrade_workspace_sek', { confirm: asked.confirmation.token })).code, 'CONFIRMATION_INVALID');
  await writeFile(join(f.root, 'Osorterat', 'Fabricated.txt'), 'Fabricated inbox material.');
  const complete = await snapshot(f.root);
  assert.equal((await f.call('upgrade_workspace_sek')).alreadyUpgraded, true);
  assert.deepEqual(await snapshot(f.root), complete);
});

for (const occupied of ['file', 'directory']) test(`occupied unrecorded inbox refuses without writes (${occupied})`, async t => {
  const f = await setup(t), path = join(f.root, 'Osorterat');
  if (occupied === 'directory') { await mkdir(path); await writeFile(join(path, 'Fabricated.txt'), 'Fabricated bytes.'); }
  else await writeFile(path, 'Fabricated bytes.');
  const before = await snapshot(f.root), reply = await f.call('upgrade_workspace_sek');
  assert.equal(reply.code, 'PARTIAL'); assert.equal(reply.reason, 'inbox-invalid');
  assert.equal(reply.effect, 'none'); assert.equal(Object.hasOwn(reply, 'confirmation'), false);
  assert.deepEqual(await snapshot(f.root), before);
});

test('empty unrecorded inbox offers confirmed marker-only recovery', async t => {
  const f = await setup(t); await mkdir(join(f.root, 'Osorterat'));
  const before = await snapshot(f.root), asked = await f.call('upgrade_workspace_sek');
  assert.equal(asked.code, 'PARTIAL'); assert.equal(asked.reason, 'inbox-upgrade-incomplete');
  assert.deepEqual(await snapshot(f.root), before);
  const reply = await f.call('upgrade_workspace_sek', { confirm: asked.confirmation.token });
  assert.equal(reply.ok, true); assert.deepEqual(reply.created, []);
});

for (const action of ['accept', 'decline', 'cancel']) test(`host ${action} controls the upgrade`, async t => {
  let questions = 0;
  const f = await setup(t, async request => {
    questions++;
    assert.doesNotMatch(request.params.message, /_system|jsonl|MiB|[/\\]/);
    return { action, ...(action === 'accept' ? { content: { confirm: true } } : {}) };
  });
  const before = await snapshot(f.root), reply = await f.call('upgrade_workspace_sek');
  assert.equal(questions, 1); assert.equal(reply.ok, action === 'accept');
  if (action === 'accept') {
    assert.equal(reply.confirmedBy, 'host'); assert.equal((await f.call('upgrade_workspace_sek')).alreadyUpgraded, true);
    assert.equal(questions, 1);
  } else { assert.equal(reply.code, 'NEEDS_CONFIRMATION');
    assert.equal(typeof reply.confirmation?.token, 'string');
    assert.deepEqual(await snapshot(f.root), before); }
});

test('pre-upgrade server lookup reads earlier receipts without granting inbox write admission', async t => {
  const f = await setup(t);
  const { OwnWorkStore } = await import('../dist/own-work-store.js');
  const { MaterialAdd } = await import('../dist/material-add.js');
  const { WorkspaceRead } = await import('../dist/workspace-read.js');
  const { randomUUID } = await import('node:crypto');
  const ref = (await f.check.check()).ref;
  const store = await OwnWorkStore.connectFolder(f.root, 'Eget material', ref);
  const legacy = new MaterialAdd({ instance: 'fabricated-earlier', workspace: ref, under: workspaceReadRef('Eget material'),
    store: async () => store, reads: new WorkspaceRead('fabricated-earlier', async () => ({ path: f.root, ref })) });
  const request = { operationId: randomUUID(), under: workspaceReadRef('Eget material'), name: 'Earlier.txt',
    mediaType: 'text/plain', content: Buffer.from('Fabricated earlier import.').toString('base64') };
  const saved = await legacy.add(request); assert.equal(saved.ok, true);
  const before = await snapshot(f.root), state = await strictSnapshot(f.stateDir);
  assert.equal((await f.check.check()).layout, 'differs');
  assert.equal((await f.describe()).capabilities.includes('material.add'), false);
  assert.deepEqual((await f.call('operation_lookup_sek', { operationId: request.operationId })).receipt, saved.receipt);
  assert.equal((await f.call('material_add_sek', { ...request, operationId: randomUUID() })).reason.code, 'WORKSPACE_LAYOUT_MISMATCH');
  assert.deepEqual(await snapshot(f.root), before); assert.deepEqual(await strictSnapshot(f.stateDir), state);
  const asked = await f.call('upgrade_workspace_sek');
  assert.equal((await f.call('upgrade_workspace_sek', { confirm: asked.confirmation.token })).ok, true);
  assert.deepEqual((await f.call('operation_lookup_sek', { operationId: request.operationId })).receipt, saved.receipt);
});

test('regular operating-system metadata permits marker-only recovery and remains byte-unchanged', async t => {
  const f = await setup(t), inbox = join(f.root, 'Osorterat'); await mkdir(inbox);
  for (const name of ['.DS_Store', 'Thumbs.db', '~$Fabricated.docx']) await writeFile(join(inbox, name), `Fabricated metadata: ${name}\r\n`);
  const before = await snapshot(f.root), asked = await f.call('upgrade_workspace_sek');
  assert.equal(asked.code, 'PARTIAL'); assert.equal(asked.reason, 'inbox-upgrade-incomplete');
  assert.deepEqual(await snapshot(f.root), before);
  const reply = await f.call('upgrade_workspace_sek', { confirm: asked.confirmation.token });
  assert.equal(reply.ok, true); assert.deepEqual(reply.created, []);
  const after = await snapshot(f.root);
  for (const entry of before) if (entry[0] !== '.sekundanten.json') assert.deepEqual(after.find(item => item[0] === entry[0]), entry);
});

test('a directory disguised as operating-system metadata still refuses inbox recovery', async t => {
  const f = await setup(t); await mkdir(join(f.root, 'Osorterat', 'Thumbs.db'), { recursive: true });
  const before = await snapshot(f.root), reply = await f.call('upgrade_workspace_sek');
  assert.equal(reply.code, 'PARTIAL'); assert.equal(reply.reason, 'inbox-invalid');
  assert.deepEqual(await snapshot(f.root), before);
});

test('a failed host question reports no effect and preserves the workspace', async t => {
  const f = await setup(t, async () => { throw new Error('Fabricated host failure'); });
  const before = await snapshot(f.root), reply = await f.call('upgrade_workspace_sek');
  assert.equal(reply.code, 'NEEDS_CONFIRMATION'); assert.equal(reply.effect, 'none'); assert.equal(typeof reply.confirmation?.token, 'string');
  assert.deepEqual(await snapshot(f.root), before);
});

test('racing upgrade calls consume one token and perform one amendment', async t => {
  const f = await setup(t), before = await snapshot(f.root), asked = await f.call('upgrade_workspace_sek');
  const replies = await Promise.all([f.call('upgrade_workspace_sek', { confirm: asked.confirmation.token }),
    f.call('upgrade_workspace_sek', { confirm: asked.confirmation.token })]);
  assert.equal(replies.filter(reply => reply.ok).length, 1);
  assert.equal(replies.filter(reply => reply.code === 'BUSY').length, 1);
  assert.equal((await f.call('upgrade_workspace_sek', { confirm: asked.confirmation.token })).code, 'CONFIRMATION_INVALID');
  const marker = JSON.parse(await readFile(join(f.root, '.sekundanten.json'), 'utf8'));
  assert.equal(marker.layout.folders.filter(folder => folder === 'Osorterat').length, 1);
  const after = await snapshot(f.root);
  for (const entry of before) if (entry[0] !== '.sekundanten.json') assert.deepEqual(after.find(item => item[0] === entry[0]), entry);
});

for (const target of ['inbox', 'metadata']) test(`a linked ${target} refuses inbox recovery without writes`, async t => {
  const f = await setup(t), { symlink } = await import('node:fs/promises');
  const inbox = join(f.root, 'Osorterat');
  if (target === 'metadata') await mkdir(inbox);
  await symlink(join(f.root, 'portfolio'), target === 'inbox' ? inbox : join(inbox, 'Thumbs.db'), process.platform === 'win32' ? 'junction' : 'dir');
  const before = await snapshot(f.root), reply = await f.call('upgrade_workspace_sek');
  assert.equal(reply.code, 'PARTIAL'); assert.equal(reply.reason, 'inbox-invalid');
  assert.deepEqual(await snapshot(f.root), before);
});

test('another running binding revalidates only the completed inbox amendment and preserves other marker refusals', async t => {
  const f = await setup(t);
  const other = await Workspace.configure(f.init.config.allowedRoot, f.init.config.layout, path => f.init.describe(path));
  const initial = await f.check.check(); await other.bind(f.root, initial.ref);
  const oldRevision = other.bindingRevision;
  assert.equal((await other.check()).layout, 'differs');
  const asked = await f.call('upgrade_workspace_sek');
  assert.equal((await f.call('upgrade_workspace_sek', { confirm: asked.confirmation.token })).ok, true);
  const marker = await readFile(join(f.root, '.sekundanten.json'));
  const unrelated = JSON.parse(marker); unrelated.version = 'Fabricated changed version';
  await writeFile(join(f.root, '.sekundanten.json'), JSON.stringify(unrelated));
  assert.equal(await other.readBinding(), undefined, 'An inbox insertion must not hide another marker change');
  assert.equal(other.bindingRevision, oldRevision);
  await writeFile(join(f.root, '.sekundanten.json'), marker);
  assert.deepEqual(await other.readBinding(), { path: f.root, ref: initial.ref });
  assert.equal((await other.check()).binding, 'bound');
  assert.equal((await other.check()).layout, 'current');
  assert.notEqual(other.bindingRevision, oldRevision);
  const amended = JSON.parse(marker); amended.version = 'Fabricated changed version';
  await writeFile(join(f.root, '.sekundanten.json'), JSON.stringify(amended));
  assert.equal(await other.readBinding(), undefined);
  assert.equal((await other.check()).binding, 'bound-degraded');
});

test('an inbox amendment cannot restore a binding unbound during describe', { timeout: testTime(10000) }, async t => {
  const f = await setup(t);
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  let slow = false;
  const other = await Workspace.configure(f.init.config.allowedRoot, f.init.config.layout, async path => {
    if (slow) { entered.resolve(); await release.promise; }
    return f.init.describe(path);
  });
  t.after(() => release.resolve());
  await other.bind(f.root, (await f.check.check()).ref);
  const asked = await f.init.upgrade(f.root, {});
  assert.equal(asked.code, 'NEEDS_CONFIRMATION');
  assert.equal((await f.init.upgrade(f.root, { confirm: asked.confirmation.token })).ok, true);
  slow = true;
  const refreshing = other.refreshAmendment();
  await entered.promise;
  other.unbind();
  release.resolve();
  await refreshing;
  assert.equal(other.boundPath, undefined);
  assert.equal(other.bindingRevision, undefined);
  assert.equal(await other.readBinding(), undefined);
  assert.equal((await other.check()).binding, 'unbound');
});

for (const replace of [false, true]) test(`unbind invalidates an in-flight bind (${replace ? 'replacement' : 'initial'})`, { timeout: testTime(10000) }, async t => {
  const f = await setup(t);
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  let slow = false;
  const other = await Workspace.configure(f.init.config.allowedRoot, f.init.config.layout, async path => {
    if (slow) { entered.resolve(); await release.promise; }
    return f.init.describe(path);
  });
  t.after(() => release.resolve());
  const ref = (await f.check.check()).ref;
  if (replace) await other.bind(f.root, ref);
  slow = true;
  const binding = other.bind(f.root, ref, replace);
  await entered.promise;
  // A bind queued before the pointer refusal must also stay cancelled.
  const queued = other.bind(f.root, ref, true);
  other.unbind();
  release.resolve();
  await Promise.all([binding, queued]);
  assert.equal(other.boundPath, undefined);
  assert.equal(await other.readBinding(), undefined);
  // A new, explicit bind after the refusal is still permitted.
  await other.bind(f.root, ref);
  assert.equal(other.boundPath, f.root);
});

for (const change of ['whitespace', 'key order', 'duplicate key']) test(`an inbox amendment with an unrelated ${change} change stays diverged`, async t => {
  const f = await setup(t);
  const other = await Workspace.configure(f.init.config.allowedRoot, f.init.config.layout, path => f.init.describe(path));
  await other.bind(f.root, (await f.check.check()).ref);
  const revision = other.bindingRevision;
  const asked = await f.init.upgrade(f.root, {});
  assert.equal(asked.code, 'NEEDS_CONFIRMATION');
  assert.equal((await f.init.upgrade(f.root, { confirm: asked.confirmation.token })).ok, true);
  const markerPath = join(f.root, '.sekundanten.json');
  const marker = await readFile(markerPath, 'utf8');
  const parsed = JSON.parse(marker);
  const changed = change === 'whitespace' ? marker.replace('{', '{ ')
    : change === 'key order' ? JSON.stringify({ service: parsed.service, ...parsed }) + '\n'
      : marker.replace('"service":"sek"', '"service":"sek","service":"sek"');
  assert.notEqual(changed, marker);
  assert.deepEqual(JSON.parse(changed), parsed);
  await writeFile(markerPath, changed);
  assert.equal(await other.readBinding(), undefined);
  assert.equal(other.bindingRevision, revision);
  const checked = await other.check();
  assert.equal(checked.binding, 'bound-degraded');
  assert.equal(checked.marker, 'changed');
  assert.equal(checked.layout, 'differs');
  // Refusal leaves the original binding available for the genuine amendment.
  await writeFile(markerPath, marker);
  assert.deepEqual(await other.readBinding(), { path: f.root, ref: parsed.workspace });
  assert.equal((await other.check()).binding, 'bound');
});

test('the exact inbox insertion preserves pre-existing marker formatting and duplicate keys', async t => {
  const f = await setup(t), markerPath = join(f.root, '.sekundanten.json');
  const parsed = JSON.parse(await readFile(markerPath, 'utf8'));
  const original = JSON.stringify({ service: parsed.service, ...parsed }, null, 2)
    .replace('"service": "sek"', '"service": "sek", "service": "sek"') + '\n';
  await writeFile(markerPath, original);
  const other = await Workspace.configure(f.init.config.allowedRoot, f.init.config.layout, path => f.init.describe(path));
  await other.bind(f.root, parsed.workspace);
  assert.equal(other.boundPath, f.root);
  const asked = await f.init.upgrade(f.root, {});
  assert.equal(asked.code, 'NEEDS_CONFIRMATION');
  assert.equal((await f.init.upgrade(f.root, { confirm: asked.confirmation.token })).ok, true);
  const amended = await readFile(markerPath, 'utf8');
  assert.equal(amended.replace(',"Osorterat"]', ']'), original);
  assert.deepEqual(await other.readBinding(), { path: f.root, ref: parsed.workspace });
  assert.equal((await other.check()).binding, 'bound');
});

test('a second running process resumes reads and writes after the inbox upgrade without retaining its old lookup store', async t => {
  let sdk;
  cleanupAfterTest(t, () => sdk?.close(), 'close');
  const f = await setup(t);
  const { OwnWorkStore } = await import('../dist/own-work-store.js');
  const { MaterialAdd } = await import('../dist/material-add.js');
  const { WorkspaceRead } = await import('../dist/workspace-read.js');
  const ref = (await f.check.check()).ref;
  const store = await OwnWorkStore.connectFolder(f.root, 'Eget material', ref);
  const legacy = new MaterialAdd({ instance: 'fabricated-earlier', workspace: ref, under: workspaceReadRef('Eget material'),
    store: async () => store, reads: new WorkspaceRead('fabricated-earlier', async () => ({ path: f.root, ref })) });
  const request = { operationId: randomUUID(), under: workspaceReadRef('Eget material'), name: 'Earlier.txt',
    mediaType: 'text/plain', content: Buffer.from('Fabricated earlier import.').toString('base64') };
  const saved = await legacy.add(request); assert.equal(saved.ok, true);
  sdk = new Client({ name: 'fabricated-second-process', version: '1' });
  await sdk.connect(new StdioClientTransport({ command: process.execPath,
    args: [resolve('dist/index.js'), '--bundle', f.bundlePath, '--workspace-parent', f.init.config.allowedRoot,
      '--log-dir', await checkoutDiagnostics(t, 'second-upgrade')],
    env: { ...process.env, SEKUNDANTEN_STATE_DIR: f.stateDir }, cwd: process.cwd(), stderr: 'pipe' }));
  const call = async (name, args = {}) => (await sdk.callTool({ name, arguments: args })).structuredContent;
  assert.deepEqual((await call('operation_lookup_sek', { operationId: request.operationId })).receipt, saved.receipt);
  const asked = await f.call('upgrade_workspace_sek');
  assert.equal((await f.call('upgrade_workspace_sek', { confirm: asked.confirmation.token })).ok, true);
  assert.deepEqual((await call('operation_lookup_sek', { operationId: request.operationId })).receipt, saved.receipt);
  assert.equal((await call('workspace_tree_sek', { under: workspaceReadRef('Osorterat') })).ok, true);
  const made = await call('own_work_create', { operationId: randomUUID(), title: 'Fabricated resumed draft', text: 'Fabricated saved bytes.' });
  assert.equal(made.ok, true, JSON.stringify(made));
  const read = await call('own_work_read', { target: made.target });
  assert.equal(read.ok, true); assert.equal(read.document.properties.title, 'Fabricated resumed draft');
});
