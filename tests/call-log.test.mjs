import { testTime } from './time.mjs';
import { cleanupAfterTest } from './helpers.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { z } from 'zod';
import { installCallLogging } from '../dist/call-logging.js';
import { appendLog, callLineSchema, loggedTools } from '../dist/workspace-logs.js';
import { rows, temporaryDirectory } from './helpers.mjs';
import { logFixture } from './log-fixture.mjs';
for (const tool of ['usage_notice_acknowledge_sek', 'usage_logging_stop_sek']) test(`historical ${tool} calls still parse after retirement`, () => {
  const row = { at: '2026-12-02T12:34:56.789Z', callId: randomUUID(), tool,
    outcome: 'ok', code: 'OK', durationMs: 1, resultBytes: 2, methodologyVersion: 'a'.repeat(64) };
  assert.equal(callLineSchema.safeParse(row).success, true);
  assert.ok(loggedTools.includes(tool));
});
const pathOf = root => join(root, '_system/logs/calls.jsonl');
// flush bounds shutdown to two seconds; it does not promise that a slow sink has drained.
async function waitForCallRows(root, count) {
  const deadline = performance.now() + testTime(process.platform === 'win32' ? 60_000 : 10_000);
  let observed = 0;
  do {
    const lines = await rows(pathOf(root), { completeLinesOnly: true }).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
    observed = lines.length;
    if (observed >= count) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  } while (performance.now() < deadline);
  assert.fail(`Expected ${count} completed call-log rows; observed ${observed}`);
}
async function harness(t, destination, sink) {
  const server = new McpServer({ name: 'fabricated', version: '1' });
  const logger = installCallLogging(server.server, destination, 'a'.repeat(64), sink);
  for (const name of ['own_work_read', 'own_work_create', 'own_work_commit']) server.registerTool(name, { inputSchema: z.strictObject({ fail: z.boolean().optional() }) }, ({ fail }) => {
    if (fail) throw Error('Fabricated private error');
    return { content: [{ type: 'text', text: 'Fabricated private reply' }] };
  });
  const client = new Client({ name: 'fabricated', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair(); await server.connect(b); await client.connect(a); cleanupAfterTest(t, () => client.close(), 'close');
  return { client, logger, server };
}
for (const slow of [false, true]) test(`pinned SDK wrapper logs every tool and alias, invalid arguments, unknown names and thrown handlers exactly once${slow ? ' with a slow sink' : ''}`, { timeout: testTime(process.platform === 'win32' ? 180_000 : 30_000) }, async t => {
  const root = await temporaryDirectory(t, 'sek-calls-');
  const f = await harness(t, () => ({ path: root }), slow ? async (target, row) => {
    await new Promise(resolve => setTimeout(resolve, 400));
    return appendLog(target, 'calls.jsonl', row);
  } : undefined);
  for (const name of ['own_work_read', 'own_work_create', 'own_work_commit']) await f.client.callTool({ name, arguments: {} });
  await f.client.callTool({ name: 'Fabricated unknown private name', arguments: { private: 'Fabricated private arguments' } });
  await f.client.callTool({ name: 'own_work_create', arguments: { private: 'Fabricated private arguments' } });
  await f.client.callTool({ name: 'own_work_commit', arguments: { fail: true } });
  await f.logger.flush();
  await waitForCallRows(root, 6);
  const lines = await rows(pathOf(root));
  assert.equal(lines.length, 6);
  assert.deepEqual(lines.slice(0, -3).map(line => line.tool), ['own_work_read', 'own_work_create', 'own_work_commit']);
  assert.deepEqual(lines.slice(-3).map(line => line.outcome), ['error', 'error', 'error']);
  assert.equal(lines.at(-3).tool, 'unknown_tool');
  assert.deepEqual(lines.slice(-3).map(row => row.code), ['unknown_tool', 'INVALID_INPUT', 'INTERNAL_ERROR']);
  for (const row of lines) {
    assert.equal(callLineSchema.safeParse(row).success, true);
    assert.deepEqual(row.caller, { route: 'client', client: 'stdio' });
  }
  assert.equal(JSON.stringify(lines).includes('Fabricated'), false);
});
test('no bound workspace means no log line or folder; the call never waits for its log', async t => {
  const root = await temporaryDirectory(t, 'sek-no-calls-');
  const unbound = await harness(t, () => undefined);
  await unbound.client.callTool({ name: 'own_work_read', arguments: {} }); await unbound.logger.flush();
  assert.deepEqual(await readdir(root), []);
  let finish, started = false;
  const delayed = await harness(t, () => ({ path: root }), async () => { started = true; await new Promise(resolve => { finish = resolve; }); });
  const reply = await delayed.client.callTool({ name: 'own_work_read', arguments: {} });
  assert.equal(reply.content[0].text, 'Fabricated private reply'); assert.equal(started, true);
  finish(); await delayed.logger.flush();
});
test('reply size is measured only when the call has a log destination', async () => {
  for (const scenario of ['unbound', 'bound', 'initialised', 'unsupported']) {
    let wrapped, measured = 0;
    const lines = [], target = { path: 'unused' };
    const protocol = { connect: async () => {}, setRequestHandler: (_schema, handler) => { wrapped = handler; } };
    const logger = installCallLogging(protocol, reply => scenario === 'bound' || scenario === 'unsupported' || scenario === 'initialised' && reply ? target : undefined,
      'a'.repeat(64), async (_target, row) => { lines.push(row); });
    const reply = { content: [], structuredContent: scenario === 'unsupported' ? { ok: false, code: 'DRIVE_UNSUPPORTED' } : { ok: true },
      toJSON() { measured++; return { content: [] }; } };
    protocol.setRequestHandler({}, async () => reply);
    assert.equal(await wrapped({ method: 'tools/call', params: { name: scenario === 'initialised' ? 'init_workspace_sek' : 'own_work_read' } }, {}), reply);
    await logger.flush();
    const logged = scenario === 'bound' || scenario === 'initialised';
    assert.equal(measured, logged ? 1 : 0, scenario);
    assert.equal(lines.length, logged ? 1 : 0, scenario);
    if (logged) assert.equal(lines[0].resultBytes, Buffer.byteLength('{"content":[]}'));
  }
});
test('text-only method replies retain call-log outcomes and unsupported-drive suppression', async () => {
  for (const tool of ['support_discover', 'support_prepare', 'method_read_sek']) {
    for (const code of [null, 'UNKNOWN_METHOD', 'DRIVE_UNSUPPORTED']) {
      let wrapped;
      const lines = [], protocol = { connect: async () => {}, setRequestHandler: (_schema, handler) => { wrapped = handler; } };
      const logger = installCallLogging(protocol, () => ({ path: 'unused' }), 'a'.repeat(64), async (_target, row) => { lines.push(row); });
      const reply = { ...(code ? { isError: true } : {}), content: [{ type: 'text', text: JSON.stringify({ ok: !code, ...(code ? { code } : {}) }) }] };
      protocol.setRequestHandler({}, async () => reply);
      assert.equal(await wrapped({ method: 'tools/call', params: { name: tool } }, {}), reply);
      await logger.flush();
      assert.equal(lines.length, code === 'DRIVE_UNSUPPORTED' ? 0 : 1);
      if (lines.length) {
        assert.equal(lines[0].code, code);
        assert.equal(lines[0].outcome, code ? 'error' : 'ok');
        assert.equal(lines[0].resultBytes, Buffer.byteLength(JSON.stringify(reply)));
      }
    }
  }
});
test('unwritable logs leave the reply byte-identical and a binding swap never redirects the call', async t => {
  const root = await temporaryDirectory(t, 'sek-call-fail-');
  await mkdir(join(root, '_system/logs'), { recursive: true });
  await mkdir(pathOf(root));
  const withLog = await harness(t, () => ({ path: root }));
  const withoutLog = await harness(t, () => undefined);
  const request = { name: 'own_work_read', arguments: {} };
  assert.equal(JSON.stringify(await withLog.client.callTool(request)), JSON.stringify(await withoutLog.client.callTool(request)));
  await withLog.logger.flush();
  const old = await temporaryDirectory(t, 'sek-call-old-'), moved = old + '-moved';
  const identity = await stat(old, { bigint: true });
  const swapped = await harness(t, () => ({ path: old, identity }), async (destination, row) => {
    await rename(old, moved); t.after(async () => { await rename(moved, old); });
    await mkdir(old); t.after(async () => { const { rm } = await import('node:fs/promises'); await rm(old, { recursive: true, force: true }); });
    return appendLog(destination, 'calls.jsonl', row);
  });
  await swapped.client.callTool(request); await swapped.logger.flush();
  assert.deepEqual(await readdir(old), []); assert.deepEqual(await readdir(moved), []);
});
test('production call logging starts only with a bound workspace and box mode has none', async t => {
  const f = await logFixture(t);
  await f.describe();
  assert.deepEqual(await readdir(f.allowed), []);
  await f.initialise();
  await f.describe();
  await f.server.close(); await f.closeDeclarations();
  const lines = await rows(pathOf(f.root));
  assert.ok(lines.some(row => row.tool === 'init_workspace_sek'));
  assert.ok(lines.some(row => row.tool === 'describe_workspace_sek'));
  const box = await logFixture(t, { mode: 'box' });
  await box.call('describe_workspace_sek');
  assert.deepEqual(await readdir(box.allowed), []);
});

test('a successful workspace switch logs its setup call in the newly confirmed workspace', async t => {
  const f = await logFixture(t); await f.initialise();
  const other = join(f.allowed, 'other');
  const proposal = await f.call('init_workspace_sek', { location: other });
  const switched = await f.call('init_workspace_sek', { location: other, confirm: proposal.confirmation.token });
  assert.equal(switched.ok, true); assert.equal(switched.pointer, 'written');
  assert.equal(f.check.boundPath === other, true, 'the confirmed choice must bind the new workspace');
  await f.server.close();
  const lines = await rows(pathOf(other));
  assert.equal(lines.length, 1); assert.equal(lines[0].tool, 'init_workspace_sek');
});

test('a bound box and the synthetic server create no call or event logs', async t => {
  const f = await logFixture(t, { mode: 'box' });
  const { WorkspaceInit } = await import('../dist/init-workspace.js');
  const local = await WorkspaceInit.configure(process.cwd(), f.allowed, 'fixture', { stateDir: join(f.allowed, 'local-state') });
  const proposed = await local.run({ location: f.root });
  const made = await local.run({ location: f.root, confirm: proposed.confirmation.token });
  await f.check.bind(f.root, made.workspace.ref);
  assert.equal(f.check.boundPath, f.root);
  await f.describe(); await f.call('workspace_tree_sek');
  await assert.rejects(readFile(pathOf(f.root)), { code: 'ENOENT' });
  const { seedOwnWork } = await import('../tools/seed-own-work.mjs');
  const { OwnWorkStore } = await import('../dist/own-work-store.js');
  const { createOwnWorkServer } = await import('../dist/own-work-server.js');
  const parent = await temporaryDirectory(t, 'sek-native-');
  const seeded = await seedOwnWork(parent), store = await OwnWorkStore.connect(seeded.root);
  const server = createOwnWorkServer({ name: 'fabricated', version: '1', build: 'a'.repeat(64) }, store, 'learner');
  const client = new Client({ name: 'fabricated', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair(); await server.connect(b); await client.connect(a); cleanupAfterTest(t, () => client.close(), 'close');
  await client.callTool({ name: 'own_work_describe', arguments: {} });
  const target = { serviceId: 'sekundanten', workspaceId: seeded.workspaceId, objectId: seeded.masterId };
  const document = await store.read(target, 'learner');
  await client.callTool({ name: 'own_work_commit', arguments: { target, operationId: randomUUID(), expectedRevision: document.revision, changes: { properties: { set: { title: 'Fabricated change' } } } } });
  assert.equal((await readdir(seeded.root)).includes('_system'), false);
});

test('concurrent successful initialisations retain the destination captured before diagnostics', async t => {
  const f = await logFixture(t);
  let release, reached;
  const paused = new Promise(resolve => { reached = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const append = f.diagnostics.append.bind(f.diagnostics); let held = false;
  f.diagnostics.append = async row => {
    if (!held && row.operation === 'init_workspace_sek' && row.outcome === 'created') { held = true; reached(); await gate; }
    return append(row);
  };
  const first = f.initialise(); await paused;
  const other = join(f.allowed, 'other');
  const asked = await f.call('init_workspace_sek', { location: other });
  const second = await f.call('init_workspace_sek', { location: other, confirm: asked.confirmation.token });
  release(); assert.equal((await first).ok, true); assert.equal(second.ok, true);
  await f.server.close();
  const a = await rows(pathOf(f.root)), b = await rows(pathOf(other));
  assert.equal(a.filter(row => row.outcome === 'ok' && row.code === null).length, 1);
  assert.equal(b.filter(row => row.outcome === 'ok' && row.code === null).length, 1);
});

test('production tool declarations match the closed log tool list', { timeout: testTime(process.platform === 'win32' ? 180_000 : 30_000) }, async t => {
  const f = await logFixture(t);
  await f.initialise();
  await waitForCallRows(f.root, 1);
  const listed = await f.sdk.listTools();
  const names = listed.tools.map(tool => tool.name);
  assert.ok(names.includes('usage_export_sek'));
  assert.ok(names.includes('usage_log_status_sek'));
  assert.deepEqual(names.filter(name => !loggedTools.includes(name)), []);
  assert.deepEqual(loggedTools.filter(name => !names.includes(name)).sort(), ['ai_request_add_sek', 'ai_request_add_workspace_sek', 'content_read', 'describe_workspace_sek', 'own_work_result_read', 'service_course_read_sek', 'unknown_tool', 'usage_log_choice_sek', 'usage_logging_stop_sek', 'usage_notice_acknowledge_sek']);
  for (const name of names) await f.sdk.callTool({ name, arguments: {} });
  await waitForCallRows(f.root, names.length + 1);
  await f.server.close();
  const lines = await rows(pathOf(f.root));
  assert.equal(lines.length, names.length + 1);
  assert.deepEqual(lines.slice(-names.length).map(row => row.tool), names);
});
test('server close waits for queued call lines without delaying the call', async t => {
  let finish, complete = false;
  const f = await harness(t, () => ({ path: 'unused' }), async () => { await new Promise(resolve => { finish = resolve; }); complete = true; });
  await f.client.callTool({ name: 'own_work_read', arguments: {} });
  let closedSettled = false;
  const closed = f.server.close().then(() => { closedSettled = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(closedSettled, false); assert.equal(complete, false);
  finish(); await closed; assert.equal(complete, true); assert.equal(closedSettled, true);
});

test('ordinary domain codes survive and confirmation proposals have an ok outcome', async t => {
  const f = await logFixture(t); await f.initialise();
  const proposal = await f.call('init_context_sek', { workspaceRef: f.check.logDestination().ref, operationId: randomUUID() });
  assert.equal(proposal.code, 'NEEDS_CONFIRMATION');
  await f.call('own_work_read', { target: { serviceId: 'sekundanten', workspaceId: randomUUID(), objectId: randomUUID() } });
  await f.server.close();
  const lines = await rows(pathOf(f.root));
  assert.equal(lines.at(-2).code, 'NEEDS_CONFIRMATION'); assert.equal(lines.at(-2).outcome, 'ok');
  assert.equal(lines.at(-1).code, 'SCOPE_MISMATCH');
});

for (const peer of [false, true]) test(`close drains handlers that finish after cancellation (peer=${peer})`, async t => {
  const root = await temporaryDirectory(t, 'sek-late-call-');
  const server = new McpServer({ name: 'fabricated', version: '1' });
  const logger = installCallLogging(server.server, () => ({ path: root }), 'a'.repeat(64));
  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  server.registerTool('own_work_read', { inputSchema: z.strictObject({}) }, async (_request, extra) => {
    entered();
    await new Promise(resolve => extra.signal.addEventListener('abort', () => setImmediate(resolve), { once: true }));
    return { content: [] };
  });
  const client = new Client({ name: 'fabricated', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b); await client.connect(a);
  const call = client.callTool({ name: 'own_work_read', arguments: {} }).catch(() => undefined);
  await started;
  await (peer ? client.close() : server.close());
  assert.equal((await rows(pathOf(root))).length, 1);
  await logger.flush(); await call; await client.close();
});

test('close bounds a hung sink with an unreferenced two-second timer', { timeout: testTime(4000) }, async t => {
  const f = await harness(t, () => ({ path: 'unused' }), () => new Promise(() => {}));
  await f.client.callTool({ name: 'own_work_read', arguments: {} });
  const original = globalThis.setTimeout, timers = [];
  globalThis.setTimeout = (...args) => { const timer = original(...args); timers.push(timer); return timer; };
  // The test host keeps this deliberately hung promise observable until the deadline.
  const keepAlive = setInterval(() => {}, 50);
  try {
    const started = performance.now(), closed = f.server.close();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(timers.length, 1); assert.equal(timers[0].hasRef(), false);
    await closed;
    assert.ok(performance.now() - started >= 1900); assert.ok(performance.now() - started < 2800);
  } finally { globalThis.setTimeout = original; clearInterval(keepAlive); }
});

test('close drains a call dispatched just before its wrapper enters', async t => {
  const root = await temporaryDirectory(t, 'sek-dispatch-close-');
  const f = await harness(t, () => ({ path: root }));
  const call = f.client.callTool({ name: 'own_work_read', arguments: {} }).catch(() => undefined);
  await f.server.close();
  assert.equal((await rows(pathOf(root))).length, 1);
  await call;
});

test('successful reads log only the resolved workspace path; refusals and method reads name nothing', async t => {
  const { writeFile } = await import('node:fs/promises');
  const { workspaceReadRef } = await import('../dist/workspace-read.js');
  const f = await logFixture(t); await f.initialise();
  const path = 'Eget material/Årlig läsning.txt';
  await writeFile(join(f.root, path), 'Fabricated private body');
  const expected = [];
  for (const tool of ['file_read_sek', 'workspace_file_sek']) {
    assert.equal((await f.call(tool, { ref: workspaceReadRef(path) })).ok, true); expected.push([tool, path]);
    assert.equal((await f.call(tool, { ref: workspaceReadRef(path), range: { offset: 0, length: 3 } })).ok, true); expected.push([tool, path]);
  }
  assert.equal((await f.call('workspace_tree_sek', { under: workspaceReadRef('Eget material') })).ok, true);
  expected.push(['workspace_tree_sek', 'Eget material']);
  const saved = await f.call('own_work_create', { operationId: randomUUID(), title: 'Fabricated note', text: 'Fabricated private saved body' });
  assert.equal((await f.call('own_work_read', { target: saved.target })).ok, true);
  expected.push(['own_work_read', `${saved.folder}/${saved.name}`]);
  for (const [tool, args] of [
    ['workspace_tree_sek', {}], ['workspace_tree_sek', { scope: 'wrong' }],
    ['file_read_sek', { ref: workspaceReadRef('Eget material/Missing.txt') }],
    ['workspace_file_sek', { ref: workspaceReadRef(path), range: { offset: 1000, length: 1 } }],
    ['file_read_sek', { ref: workspaceReadRef('_system/private.txt') }],
    ['own_work_read', { target: { ...saved.target, workspaceId: randomUUID() } }],
  ]) await f.call(tool, args);
  const started = await f.call('sekundanten_start');
  await f.call('method_read_sek', { id: 'foundation', releaseIdentity: started.releaseIdentity });
  await f.server.close();
  const lines = await rows(pathOf(f.root));
  assert.deepEqual(lines.filter(line => line.path).map(line => [line.tool, line.path]), expected);
  assert.ok(lines.filter(line => line.outcome === 'error').every(line => !Object.hasOwn(line, 'path')));
  assert.equal(lines.at(-1).tool, 'method_read_sek'); assert.equal(Object.hasOwn(lines.at(-1), 'path'), false);
  assert.equal(JSON.stringify(lines).includes('Fabricated private'), false);
});

test('invalid resolved paths are omitted without losing a call line or changing the reply', async () => {
  const { resolvedRead } = await import('../dist/resolved-read.js');
  for (const path of ['/absolute', '../parent', 'a/../parent', 'C:\\file', 'C:file', 'a\nfile', 'a\u202efile', 'a\u200bfile', 'a\u200dfile', 'a\u00adfile', 'a\ud800file', 'a\u2028file', 'a\u2029file', 'x'.repeat(4097), 'Eget material/Å.txt']) {
    let wrapped;
    const lines = [], protocol = { connect: async () => {}, setRequestHandler: (_schema, handler) => { wrapped = handler; } };
    const logger = installCallLogging(protocol, () => ({ path: 'unused' }), 'a'.repeat(64), async (_target, row) => { lines.push(row); });
    for (const [tool, ok, tagged] of [['file_read_sek', true, true], ['file_read_sek', false, true], ['method_read_sek', true, true], ['file_read_sek', true, false]]) {
      const data = { ok, path: 'Raw reply path must not be used' };
      if (tagged) resolvedRead(data, path);
      const reply = { content: [], structuredContent: data };
      protocol.setRequestHandler({}, async () => reply);
      assert.equal(await wrapped({ method: 'tools/call', params: { name: tool, arguments: { path } } }, {}), reply);
    }
    await logger.flush(); assert.equal(lines.length, 4);
    assert.equal(lines[0].path, path === 'Eget material/Å.txt' ? path : undefined);
    assert.ok(lines.slice(1).every(row => !Object.hasOwn(row, 'path')));
    assert.ok(lines.every(row => callLineSchema.safeParse(row).success));
  }
});

const offer = ['fabricated', 'offer'].join('-');
for (const code of ['ROOT_REQUIRED', 'LOCATION_REQUIRED', 'NEEDS_CONFIRMATION', 'DECLINED'])
  for (const offered of ['proposal', 'token', 'neither']) test(`workspace proposal call logging classifies ${code} with ${offered}`, async () => {
    let wrapped;
    const lines = [], protocol = { connect: async () => {}, setRequestHandler: (_schema, handler) => { wrapped = handler; } };
    const logger = installCallLogging(protocol, () => ({ path: 'unused' }), 'a'.repeat(64), async (_target, row) => { lines.push(row); });
    const data = { ok: false, code, ...(offered === 'proposal' ? { proposal: { root: '/fabricated/proposed-root' } }
      : offered === 'token' ? { confirmation: { token: offer } } : {}) };
    const expected = offered !== 'neither' && code !== 'DECLINED' ? 'ok' : 'error';
    const reply = { ...(expected === 'error' ? { isError: true } : {}), structuredContent: data,
      content: [{ type: 'text', text: JSON.stringify(data) }] };
    protocol.setRequestHandler({}, async () => reply);
    assert.equal(await wrapped({ method: 'tools/call', params: { name: 'init_workspace_sek' } }, {}), reply);
    await logger.flush();
    assert.equal(lines.length, 1); assert.equal(lines[0].code, code);
    assert.equal(lines[0].outcome, expected);
    assert.equal(Object.hasOwn(lines[0], 'path'), false);
    assert.equal(JSON.stringify(lines).includes(offer), false);
    assert.equal(JSON.stringify(lines).includes('proposed-root'), false);
  });
