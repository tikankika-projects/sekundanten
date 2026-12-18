import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, readFile, writeFile, readdir, rm, lstat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { WorkspaceInit } from '../dist/init-workspace.js';
import { loadCatalogue } from '../dist/catalogue.js';
import { createServer } from '../dist/server.js';
import { registerNovaSurface } from '../dist/nova-surface.js';
import { Diagnostics } from '../dist/diagnostics.js';
import { Workspace } from '../dist/workspace.js';
import { workspaceReadRef } from '../dist/workspace-read.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { fixtureCredential } from '../tools/fixture-credential.mjs';
import { fixture, temporaryDirectory, cleanupAfterTest } from './helpers.mjs';
import { BoxUsageRecovery } from '../dist/box-usage-recovery.js';
import { boxUsageLogSettings } from '../dist/usage-log-settings.js';
import { openUsageLog } from '../dist/vendor/usage-log/src/usage-log.js';
import { testTime } from './time.mjs';

const fabricatedServiceVersion = '0.0.0';

async function rows(parent) {
  const values = [];
  for (const entry of await readdir(parent, { withFileTypes: true }).catch(error => { if (error.code === 'ENOENT') return []; throw error; })) {
    const path = join(parent, entry.name);
    if (entry.isDirectory()) values.push(...await rows(path));
    else if (entry.name.startsWith('usage-') && entry.name.endsWith('.jsonl')) values.push(...(await readFile(path, 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse));
  }
  return values;
}
async function provision(t, enabled = true, adopted = false) {
  const f = await fixture(undefined, { production: true }); cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  // An adopted allocation must be outside known temporary roots. This fabricated
  // fixture is removed after the test; its pathname establishes no real lifetime.
  const outer = adopted ? await mkdtemp(join(homedir(), '.bu-')) : await temporaryDirectory(t, 'sek-box-usage-');
  if (adopted) cleanupAfterTest(t, () => rm(outer, { recursive: true, force: true }));
  const state = join(outer, 'state'), parent = join(outer, 'logs');
  const init = await WorkspaceInit.configure(process.cwd(), f.root, fabricatedServiceVersion, { stateDir: state });
  const location = join(f.root, 'Study'), asked = await init.run({ location });
  assert.equal((await init.run({ location, confirm: asked.confirmation.token })).ok, true);
  await writeFile(join(state, 'allowed-root'), f.root, { mode: 0o600 });
  await mkdir(parent, { mode: 0o700 });
  if (enabled) await writeFile(join(state, 'usage-log-provision.json'), JSON.stringify({ format: 1, onePerson: true, logParent: parent }), { mode: 0o600 });
  const credential = await fixtureCredential(outer);
  const note = 'Fabricated box reading bytes.\r\n';
  await writeFile(join(location, 'Fabricated.txt'), note);
  const directories = [];
  const connect = async (route, connectionMode = 'bridged', serviceMode = 'developer') => {
    const directory = join(adopted ? join(outer, 'diagnostics') : parent, randomUUID()); directories.push(directory);
    const client = new Client({ name: 'NOVA', version: '1' });
    cleanupAfterTest(t, () => client.close(), 'close');
    const transport = new StdioClientTransport({ command: process.execPath, stderr: 'pipe',
      args: ['dist/index.js', '--bundle', f.path, '--mode', 'box', '--route', route, '--connection-mode', connectionMode,
        '--client-label', 'fabricated-box', ...(adopted
          ? ['--service-mode', serviceMode, '--usage-log-dir', parent, '--box-workspace', location]
          : ['--developer-mode', 'true']), '--log-dir', directory],
      env: { ...process.env, ...credential, SEKUNDANTEN_STATE_DIR: state } });
    let diagnostic = '';
    transport.stderr?.on('data', bytes => { diagnostic += bytes; });
    try { await client.connect(transport); }
    catch (error) { throw new Error(`Fabricated ${route} launch failed: ${diagnostic}`, { cause: error }); }
    const call = (name, args = {}) => client.callTool({ name, arguments: args });
    return { client, call, directory };
  };
  return { ...f, outer, state, parent, location, note, directories, connect };
}

for (const delivery of ['held', 'failed', 'cancelled']) test(`real recovery resume respects a ${delivery} box notice send`, async t => {
  const f = await provision(t, false, true);
  const init = await WorkspaceInit.configure(process.cwd(), f.root, fabricatedServiceVersion, { stateDir: f.state, mode: 'box' });
  const check = await Workspace.configure(f.root, init.config.layout, location => init.describe(location));
  await check.bind(f.location, (await init.describe(f.location)).workspace, true);
  const recovery = new BoxUsageRecovery(f.state, async () => {});
  const settings = boxUsageLogSettings({ version: fabricatedServiceVersion, stateDirectory: f.state, logDirectory: f.parent,
    serviceMode: 'developer', check: async () => {}, permission: () => recovery.permission() });
  const log = await openUsageLog(settings);
  const usage = { log, ready: async () => true, endReason: 'closed', box: { setup: settings.texts.boxSetup, recovery,
    beforeCall: () => recovery.beforeCall(usage.session) } };
  const server = createServer(await loadCatalogue(f.path), new Diagnostics(join(f.outer, 'diagnostics')),
    { name: 'sekundanten', version: fabricatedServiceVersion, build: 'a'.repeat(64) },
    { serviceMode: 'developer', route: 'client', connectionMode: 'bridged', clientLabel: 'fabricated-box', workspace: { init, check } }, usage);
  const client = new Client({ name: 'NOVA', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const entered = Promise.withResolvers(), release = Promise.withResolvers(), sent = Promise.withResolvers();
  const abort = new AbortController(), send = b.send.bind(b);
  b.send = async message => {
    const notice = message.result?.content?.some(block => block.text === settings.texts.boxSetup.sv || block.text === settings.texts.boxSetup.en);
    if (!notice) return send(message);
    entered.resolve();
    try { await release.promise; if (delivery === 'failed') throw Error('Fabricated notice send failure'); return await send(message); }
    finally { sent.resolve(); }
  };
  cleanupAfterTest(t, async () => { release.resolve(); abort.abort(); await client.close(); await server.close(); await log.shutdown(2000); }, 'close');
  await server.connect(b); await client.connect(a);
  const first = client.callTool({ name: 'describe_workspace_sek', arguments: {} }, undefined, { signal: abort.signal }).catch(() => undefined);
  await entered.promise;
  const resume = () => client.callTool({ name: 'usage_log_choice_sek', arguments: { action: 'continue_with_log' } });
  const noMarker = () => assert.rejects(lstat(join(f.state, 'usage-notice.json')), { code: 'ENOENT' });
  if (delivery === 'held') {
    let finished = false;
    const resuming = resume().then(value => { finished = true; return value; });
    let timer;
    try { await Promise.race([resuming, new Promise(resolve => { timer = setTimeout(resolve, testTime(1000)); })]); }
    finally { clearTimeout(timer); }
    assert.equal(finished, false, 'resume waits for the actual notice send');
    await noMarker(); assert.deepEqual(await rows(f.parent), []);
    const stop = await client.callTool({ name: 'usage_log_choice_sek', arguments: { action: 'stop_log' } });
    assert.equal(stop.structuredContent.persisted, true, 'explicit stop remains reachable while resume waits');
    release.resolve(); await sent.promise; await first; await resuming;
    await client.callTool({ name: 'workspace_tree_sek', arguments: {} });
    assert.ok((await lstat(join(f.state, 'usage-notice.json'))).isFile());
  } else {
    if (delivery === 'cancelled') { abort.abort(); await first; await new Promise(resolve => setImmediate(resolve)); }
    release.resolve(); await sent.promise; await new Promise(resolve => setImmediate(resolve));
    if (delivery === 'failed') { abort.abort(); await first; }
    await resume();
    await client.callTool({ name: 'workspace_tree_sek', arguments: {} });
    await noMarker(); assert.deepEqual(await rows(f.parent), [], 'failed or cancelled delivery cannot enable logging');
    const stop = await client.callTool({ name: 'usage_log_choice_sek', arguments: { action: 'stop_log' } });
    assert.equal(stop.structuredContent.persisted, true);
  }
});

for (const connectionMode of ['local-stdio', 'bridged']) test(`adopted box notice, shell admission, stop and ordinary removal (${connectionMode})`, async t => {
  const f = await provision(t, false, true);
  const shell = await f.connect('shell', connectionMode);
  await shell.call('describe_workspace_sek'); await shell.call('workspace_tree_sek');
  assert.deepEqual(await rows(f.parent), [], 'shell cannot establish notice evidence');
  const peer = await f.connect('client', connectionMode);
  const tools = (await peer.client.listTools()).tools.map(tool => tool.name);
  assert.ok(tools.includes('usage_log_choice_sek'));
  const choice = (await peer.client.listTools()).tools.find(tool => tool.name === 'usage_log_choice_sek');
  assert.deepEqual(choice.annotations, { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false });
  assert.match(choice.description, /removal of stored log entries/);
  assert.ok(!tools.includes('usage_export_sek')); assert.ok(!tools.includes('usage_log_status_sek'));
  assert.ok(!(await shell.client.listTools()).tools.some(tool => tool.name.startsWith('usage_')));
  const first = await peer.call('describe_workspace_sek');
  assert.equal(first.content.length, 2);
  assert.deepEqual(await rows(f.parent), []);
  await assert.rejects(lstat(join(f.state, 'usage-notice.json')), { code: 'ENOENT' });
  await peer.call('workspace_tree_sek');
  assert.ok((await lstat(join(f.state, 'usage-notice.json'))).isFile());
  await shell.call('workspace_tree_sek');
  const collected = await rows(f.parent);
  assert.ok(collected.some(row => row.kind === 'call' && row.route === 'client'));
  assert.ok(collected.some(row => row.kind === 'call' && row.route === 'shell'));
  assert.ok(!JSON.stringify(collected).includes('Fabricated'));
  assert.ok(!JSON.stringify(collected).includes(f.location));
  const ordinary = await f.connect('client', connectionMode, 'ordinary');
  assert.deepEqual((await ordinary.client.listTools()).tools.find(tool => tool.name === 'usage_log_choice_sek').annotations, choice.annotations);
  const before = JSON.stringify(await rows(f.parent));
  await ordinary.call('workspace_tree_sek');
  assert.equal(JSON.stringify(await rows(f.parent)), before);
  const no = (await ordinary.call('usage_log_choice_sek', { action: 'stop_log' })).structuredContent;
  assert.equal(no.persisted, true); assert.equal(no.removed, true); assert.equal(no.requested, true);
  await peer.call('workspace_tree_sek'); await shell.call('workspace_tree_sek');
  assert.deepEqual(await rows(f.parent), []);
  const repeated = (await ordinary.call('usage_log_choice_sek', { action: 'stop_log' })).structuredContent;
  assert.equal(repeated.persisted, true); assert.equal(repeated.removed, true);
  const resume = (await ordinary.call('usage_log_choice_sek', { action: 'continue_with_log' })).structuredContent;
  assert.equal(resume.status, 'not-asked');
  const fresh = await f.connect('client', connectionMode);
  const resumed = (await fresh.call('usage_log_choice_sek', { action: 'continue_with_log' })).structuredContent;
  assert.equal(resumed.status, 'resumed', 'a first-call resume loads the durable off choice');
  await fresh.call('workspace_tree_sek');
  assert.ok((await rows(f.parent)).some(row => row.kind === 'call'));
  await ordinary.call('usage_log_choice_sek', { action: 'stop_log' });
  await fresh.call('workspace_tree_sek'); assert.deepEqual(await rows(f.parent), []);
});

test('one fabricated person cannot supply another person’s notice or stop choice', async t => {
  const a = await provision(t, false, true), b = await provision(t, false, true);
  const ca = await a.connect('client'), cb = await b.connect('client'), sb = await b.connect('shell');
  await ca.call('describe_workspace_sek'); await ca.call('workspace_tree_sek');
  await sb.call('workspace_tree_sek'); assert.deepEqual(await rows(b.parent), []);
  const firstB = await cb.call('describe_workspace_sek'); assert.equal(firstB.content.length, 2);
  await cb.call('workspace_tree_sek');
  await ca.call('usage_log_choice_sek', { action: 'stop_log' });
  await cb.call('workspace_tree_sek');
  assert.ok((await rows(b.parent)).filter(row => row.kind === 'call').length >= 2);
  assert.deepEqual(await rows(a.parent), []);
});

test('startup recovery contributes no synthetic usage connection', async t => {
  const f = await provision(t, false, true), peer = await f.connect('client');
  await peer.call('describe_workspace_sek'); await peer.call('workspace_tree_sek');
  await peer.client.close();
  const values = await rows(f.parent);
  assert.equal(values.filter(row => row.kind === 'connection.open').length, 1);
  assert.equal(values.filter(row => row.kind === 'connection.close').length, 1);
  assert.ok(values.every(row => row.client === 'nova'));
});

for (const provisioned of [true, false]) test(`box keeps usage logging and all usage choices unavailable (provisioned=${provisioned})`, async t => {
  const f = await provision(t, provisioned);
  for (const route of ['client', 'shell']) for (const connectionMode of ['local-stdio', 'bridged']) {
    const peer = await f.connect(route, connectionMode);
    assert.ok(!(await peer.client.listTools()).tools.some(tool => tool.name.startsWith('usage_')));
    const reply = await peer.call('describe_workspace_sek');
    assert.equal(reply.content.length, 1);
    assert.ok(!reply.structuredContent.actions.some(action => action.name.startsWith('usage.')));
    assert.equal(/usage[ -]log|användningslogg|usage[._]/i.exec(JSON.stringify(reply))?.[0], undefined);
    const tree = (await peer.call('workspace_tree_sek')).structuredContent;
    assert.equal(tree.ok, true);
    const read = (await peer.call('file_read_sek', { ref: workspaceReadRef('Fabricated.txt') })).structuredContent;
    assert.equal(read.content, f.note);
    const start = await peer.call('sekundanten_start');
    assert.equal(/usage[ -]log|användningslogg|usage[._]/i.exec(JSON.stringify(start))?.[0], undefined);
    await peer.client.close();
  }
  assert.deepEqual(await rows(f.parent), []);
  for (const name of ['usage-log-choice.json', 'usage-choice.json'])
    await assert.rejects(lstat(join(f.state, name)), { code: 'ENOENT' });
  for (const route of ['client', 'shell']) {
    const peer = await f.connect(route);
    await peer.call('describe_workspace_sek'); await peer.client.close();
  }
  assert.deepEqual(await rows(f.parent), []);
  assert.ok(!(await readdir(f.parent)).includes('usage-log'));
});

test('box shell requests reach the same box client and dispositions produce no usage log', async t => {
  const f = await provision(t), shell = await f.connect('shell'), client = await f.connect('client');
  const description = (await shell.call('describe_workspace_sek')).structuredContent;
  const workspaceRef = description.scopes.find(scope => scope.ref === 'scope:workspace').actions
    .find(action => action.tool === 'ai_request_add_workspace_sek').args.workspaceRef;
  const request = { workspaceRef, operationId: randomUUID(), scope: 'scope:workspace', text: '  Fabricated box request\r\n' };
  const saved = (await shell.call('ai_request_add_workspace_sek', request)).structuredContent;
  assert.equal(saved.effect, 'confirmed', JSON.stringify(saved));
  const step = (await client.call('next_step_sek')).structuredContent;
  assert.equal(step.content[0].text, request.text);
  assert.equal(step.content[0].path, saved.path);
  const done = (await client.call('ai_request_done_sek', { workspaceRef, ref: saved.ref, expectedRevision: saved.revision, operationId: randomUUID() })).structuredContent;
  assert.equal(done.effect, 'confirmed');
  const retained = (await shell.call('file_read_sek', { ref: saved.ref })).structuredContent;
  assert.ok(retained.content.endsWith(request.text));
  assert.deepEqual(await rows(f.parent), []);
});


for (const route of ['client', 'shell']) test(`direct box registration removes unreachable usage controls and text (${route})`, async t => {
  const f = await provision(t);
  const init = await WorkspaceInit.configure(process.cwd(), f.root, fabricatedServiceVersion, { stateDir: f.state, mode: 'box' });
  const check = await Workspace.configure(f.root, init.config.layout, location => init.describe(location));
  const description = await init.describe(f.location);
  await check.bind(f.location, description.workspace, true);
  const workspace = { init, check };
  // Deliberately pass the former launch fields: callers cannot revive the retired box path.
  const launch = { clientLabel: 'fabricated-box', route, connectionMode: 'local-stdio', serviceMode: 'developer', workspace,
    boxUsage: { status: async () => 'pending', actions: async () => [{ name: 'usage.notice', tool: 'usage_notice_acknowledge_sek' }] },
    usage: { store: {} } };
  const identity = { name: 'sekundanten', version: fabricatedServiceVersion, build: 'a'.repeat(64) };
  const handlers = new Map();
  registerNovaSurface({ registerTool(name, definition, handler) { handlers.set(name, handler); } },
    identity, 'instance:fabricated', workspace, true, undefined, undefined, undefined, launch);
  assert.ok(![...handlers.keys()].some(name => name.startsWith('usage_')));
  const described = await handlers.get('describe_workspace_sek')({});
  assert.equal(/usage[ -]log|användningslogg|usage[._]/i.exec(JSON.stringify(described))?.[0], undefined);
  const ordinaryHandlers = new Map();
  registerNovaSurface({ registerTool(name, definition, handler) { ordinaryHandlers.set(name, handler); } },
    identity, 'instance:fabricated', workspace, true, undefined, undefined, undefined, { ...launch, serviceMode: 'ordinary' });
  const ordinary = await ordinaryHandlers.get('describe_workspace_sek')({});
  assert.deepEqual({ ...described.structuredContent, serviceMode: 'ordinary' }, ordinary.structuredContent);
  const catalogue = await loadCatalogue(f.path);
  const server = createServer(catalogue, new Diagnostics(join(f.outer, 'diagnostics')), identity, launch);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'NOVA', version: '1' });
  cleanupAfterTest(t, async () => { await client.close(); await server.close(); }, 'close');
  await server.connect(b); await client.connect(a);
  assert.ok(!(await client.listTools()).tools.some(tool => tool.name.startsWith('usage_')));
  for (const name of ['describe_workspace_sek', 'sekundanten_start']) {
    const reply = await client.callTool({ name, arguments: {} });
    assert.equal(/usage[ -]log|användningslogg|usage[._]/i.exec(JSON.stringify(reply))?.[0], undefined);
  }
});
