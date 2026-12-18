import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { openUsageLog, familyTexts } from '../dist/vendor/usage-log/src/usage-log.js';
import { usageLogSettings } from '../dist/usage-log-settings.js';
import { installUsageLogging } from '../dist/usage-observer.js';
import { publishedUsageEdit } from '../dist/usage-observation.js';
import { installShellCredentialGuard } from '../dist/launch-route.js';
import { DeliveryError } from '../dist/errors.js';
import { temporaryDirectory } from './helpers.mjs';

const texts = familyTexts('Sekundanten');
async function fixture(t, refused = false) {
  const directory = await temporaryDirectory(t, 'sek-observer-');
  const log = await openUsageLog(usageLogSettings({ version: '0.0.0', stateDirectory: join(directory, 'state'),
    logDirectory: directory, developerMode: 'true', mode: 'local' }));
  const usage = { log, ready: async () => true, endReason: 'closed' };
  const session = () => usage.session ??= log.session('shell', 'nova');
  const server = new McpServer({ name: 'fiction', version: '1' });
  installUsageLogging(server.server, usage, session, () => 'en');
  if (refused) installShellCredentialGuard(server.server, async () => { throw new DeliveryError('SHELL_CREDENTIAL_INVALID', 'Fixed refusal.'); });
  server.registerTool('own_work_create', {}, async () => {
    publishedUsageEdit('added', 'own-work');
    return { structuredContent: { ok: true }, content: [{ type: 'text', text: 'Fabricated result' }] };
  });
  server.server.oninitialized = session;
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'NOVA', version: '1' });
  t.after(async () => { await client.close(); await server.close(); await log.shutdown(2000); });
  await server.connect(b); await client.connect(a);
  const rows = async () => {
    const parent = join(directory, 'usage-log');
    const folders = (await readdir(parent, { withFileTypes: true })).filter(entry => entry.isDirectory() && /^[a-f0-9-]{36}$/.test(entry.name));
    const values = [];
    for (const folder of folders) for (const file of await readdir(join(parent, folder.name))) if (/^usage-.*\.jsonl$/.test(file))
      values.push(...(await readFile(join(parent, folder.name, file), 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse));
    return values;
  };
  return { server, client, rows, session, log };
}

test('a prepared connection with no call closes with open and close and zero calls', async t => {
  const f = await fixture(t);
  assert.equal((await f.session().admit(true)).kind, 'run');
  await f.client.close(); await f.server.close();
  const values = await f.rows();
  assert.deepEqual(values.map(row => row.kind), ['connection.open', 'connection.close']);
  assert.equal(values[1].calls, 0); assert.equal(values[1].end, 'closed');
});

test('usage observes credential refusals outside the guard without changing the reply', async t => {
  const f = await fixture(t, true);
  const reply = await f.client.callTool({ name: 'own_work_create', arguments: {} });
  assert.equal(reply.structuredContent.code, 'SHELL_CREDENTIAL_INVALID');
  const call = (await f.rows()).find(row => row.kind === 'call');
  assert.equal(call.outcome, 'error');
  assert.equal(call.resultBytes, Buffer.byteLength(JSON.stringify(reply)));
  await f.client.close(); await f.server.close();
  const values = await f.rows();
  assert.equal(values.some(row => row.kind === 'edit'), false);
  assert.equal(values.at(-1).calls, 1);
});

test('actual publication emits one fixed edit and rejected unknown names stay fixed', async t => {
  const f = await fixture(t);
  await f.client.callTool({ name: 'own_work_create', arguments: {} });
  await f.client.callTool({ name: 'Fabricated private tool', arguments: {} }).catch(() => {});
  await f.client.close(); await f.server.close();
  const values = await f.rows();
  assert.deepEqual(values.filter(row => row.kind === 'edit').map(row => [row.act, row.documentKind]), [['added', 'own-work']]);
  assert.ok(values.filter(row => row.kind === 'call').every(row => row.resultBytes > 0 || row.outcome === 'error'));
  assert.equal(values.at(-1).calls, 2);
  assert.ok(!JSON.stringify(values).includes('Fabricated'));
});

function protocolFixture(overrides = {}) {
  let handler;
  const recorded = [], admissions = [];
  const session = {
    admit: async ready => { admissions.push(ready); return { kind: 'run', logging: true }; },
    settle: async (...facts) => { recorded.push(facts); return { kind: 'recorded', blocks: [] }; },
    ...overrides,
  };
  const protocol = { setRequestHandler: (_schema, value) => { handler = value; }, connect: async () => {} };
  let ready = false;
  installUsageLogging(protocol, { ready: async () => ready }, () => session, () => 'en');
  return { setReady: value => { ready = value; }, recorded, admissions,
    handle: work => protocol.setRequestHandler(CallToolRequestSchema, work),
    call: (name = 'own_work_read') => handler({ method: 'tools/call', params: { name } }, {}) };
}

for (const delivery of ['delayed', 'failed', 'cancelled']) test(`box notice ${delivery} response cannot authorise another admission; stop bypasses the barrier`, async () => {
  let handler, admissions = 0;
  const setup = { en: 'Fabricated box notice', sv: 'Fabricerad boxtext' };
  const usage = { ready: async () => true, box: { setup }, endReason: 'closed' };
  const session = {
    admit: async ready => { if (ready) admissions++; return { kind: 'run', logging: false }; },
    settle: async (_call, _edits, ready) => ({ kind: 'not-logged', blocks: admissions === 1 && ready ? [setup] : [] }),
  };
  const protocol = { setRequestHandler: (_schema, value) => { handler = value; }, connect: async () => {} };
  installUsageLogging(protocol, usage, () => session, () => 'en');
  protocol.setRequestHandler(CallToolRequestSchema, async () => ({ content: [] }));
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const transport = { send: async () => { entered.resolve(); await release.promise; if (delivery === 'failed') throw Error('Fabricated send failure'); }, close: async () => {} };
  await protocol.connect(transport);
  const abort = new AbortController();
  await handler({ method: 'tools/call', params: { name: 'own_work_read' } }, { requestId: 1, signal: abort.signal });
  const sending = transport.send({ jsonrpc: '2.0', id: 1, result: { content: [] } }).catch(() => {});
  await entered.promise;
  const second = handler({ method: 'tools/call', params: { name: 'own_work_read' } }, { requestId: 2, signal: new AbortController().signal });
  await handler({ method: 'tools/call', params: { name: 'usage_log_choice_sek' } }, {});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(admissions, 1, 'notice response is still in flight');
  if (delivery === 'cancelled') abort.abort();
  release.resolve(); await sending; await second;
  assert.equal(admissions, delivery === 'delayed' ? 2 : 1, 'failed or cancelled delivery leaves this connection unlogged');
});

test('readiness is recomputed after the one handler that records the workspace choice', async () => {
  const f = protocolFixture(); let calls = 0;
  f.handle(async () => { calls++; f.setReady(true); return { content: [] }; });
  await f.call();
  assert.deepEqual(f.admissions, [false]);
  assert.equal(f.recorded[0][2], true);
  assert.equal(calls, 1);
});

test('a throwing handler settles its fixed error facts and edits before rethrowing', async () => {
  const f = protocolFixture(); const error = Error('Fabricated failure');
  f.handle(async () => { publishedUsageEdit('added', 'material'); throw error; });
  await assert.rejects(f.call(), candidate => candidate === error);
  const [call, edits] = f.recorded[0];
  assert.equal(call.outcome, 'error'); assert.equal(call.code, 'INTERNAL_ERROR'); assert.equal(call.resultBytes, 0);
  assert.deepEqual(edits, [{ act: 'added', documentKind: 'material' }]);
});

for (const tool of ['usage_log_choice_sek', 'usage_export_sek', 'usage_log_status_sek']) test(`${tool} bypasses both admission and settle`, async () => {
  const f = protocolFixture({ admit: async () => { throw Error('Must not admit a control'); } });
  f.handle(async () => ({ content: [] }));
  assert.deepEqual(await f.call(tool), { content: [] });
  assert.deepEqual(f.recorded, []);
});

test('a stop prevents the handler and supplies the fixed text-only refusal', async () => {
  const action = { tool: 'usage_log_choice_sek', action: 'continue_without_log' };
  const f = protocolFixture({ admit: async () => ({ kind: 'stop', reply: { code: 'USAGE_LOG_UNUSABLE', question: texts.stop, action } }) });
  f.handle(async () => { assert.fail('A stopped call must not run'); });
  const reply = await f.call();
  assert.deepEqual(reply, { isError: true, content: [{ type: 'text', text: JSON.stringify({ ok: false,
    code: 'USAGE_LOG_UNUSABLE', message: texts.stop.en, personTexts: texts.stop, action }) }] });
  assert.deepEqual(f.recorded, []);
});

test('settle is awaited and its notice blocks never change the structured result', async () => {
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  const f = protocolFixture({ settle: async () => { entered.resolve(); await resume.promise;
    return { kind: 'recorded', blocks: [texts.start, texts.reminder] }; } });
  const reply = { structuredContent: { ok: true }, content: [{ type: 'text', text: 'Fabricated result' }] };
  f.handle(async () => reply);
  let finished = false;
  const result = f.call().then(value => { finished = true; return value; });
  await entered.promise; assert.equal(finished, false);
  resume.resolve(); const actual = await result;
  assert.equal(actual.structuredContent, reply.structuredContent);
  assert.deepEqual(actual.content, [...reply.content, { type: 'text', text: texts.start.en }, { type: 'text', text: texts.reminder.en }]);
  assert.equal(reply.content.length, 1);
});

test('a pre-dated reminder is delivered once, with the initial marker silent', async t => {
  const directory = await temporaryDirectory(t, 'sek-reminder-');
  const log = await openUsageLog({ ...usageLogSettings({ version: '0.0.0', stateDirectory: join(directory, 'state'),
    logDirectory: directory, developerMode: 'true', mode: 'local' }), testHooks: { reminderLockWaitMs: 2000 } });
  t.after(() => log.shutdown(2000));
  const session = log.session('client', 'unknown'), call = { tool: 'own_work_read', outcome: 'ok', code: 'OK', durationMs: 1, resultBytes: 1 };
  await session.admit(true);
  assert.deepEqual((await session.settle(call, [], true)).blocks, [texts.start]);
  const marker = join(directory, 'usage-log', '.usage-reminder.json');
  await mkdir(join(directory, 'usage-log'), { recursive: true, mode: 0o700 });
  await writeFile(marker, JSON.stringify({ at: new Date(Date.now() - 8 * 86400_000).toISOString() }), { mode: 0o600 });
  assert.deepEqual((await session.settle(call, [], true)).blocks, [texts.reminder]);
  assert.deepEqual((await session.settle(call, [], true)).blocks, []);
});

for (const tool of ['sekundanten_start', 'support_discover', 'own_work_read']) test(`disabled logging preserves the ${tool} reply byte for byte`, async t => {
  const directory = await temporaryDirectory(t, 'sek-disabled-');
  const log = await openUsageLog(usageLogSettings({ version: '0.0.0', stateDirectory: join(directory, 'state'),
    logDirectory: directory, developerMode: 'false', mode: 'local' }));
  let handler;
  const protocol = { setRequestHandler: (_schema, value) => { handler = value; }, connect: async () => {} };
  const session = log.session('client', 'unknown');
  installUsageLogging(protocol, { ready: async () => true }, () => session, () => 'en');
  const reply = { ...(tool !== 'support_discover' ? { structuredContent: { ok: true, code: 'OK' } } : {}),
    content: [{ type: 'text', text: '{"ok":true,"code":"OK"}' }] };
  protocol.setRequestHandler(CallToolRequestSchema, async () => reply);
  assert.equal(JSON.stringify(await handler({ method: 'tools/call', params: { name: tool } }, {})), JSON.stringify(reply));
  await session.close('closed'); await log.shutdown(2000);
  assert.deepEqual(await readdir(directory), []);
});

test('unavailable workspace-choice evidence is treated as not ready before and after the handler', async () => {
  let handler;
  const protocol = { setRequestHandler: (_schema, value) => { handler = value; }, connect: async () => {} };
  const observed = [];
  installUsageLogging(protocol, { ready: async () => { throw Error('Fabricated unavailable state'); } }, () => ({
    admit: async ready => { observed.push(ready); return { kind: 'run', logging: false }; },
    settle: async (_call, _edits, ready) => { observed.push(ready); return { kind: 'not-logged', blocks: [] }; },
  }), () => 'en');
  protocol.setRequestHandler(CallToolRequestSchema, async () => ({ content: [] }));
  assert.deepEqual(await handler({ method: 'tools/call', params: { name: 'own_work_read' } }, {}), { content: [] });
  assert.deepEqual(observed, [false, false]);
});

for (const stage of ['handler', 'settle']) test(`legacy export drain ${stage === 'handler' ? 'does not wait for an active handler' : 'waits for submitted usage facts'}`, async () => {
  let handler;
  const protocol = { setRequestHandler: (_schema, value) => { handler = value; }, connect: async () => {} };
  const entered = Promise.withResolvers(), held = Promise.withResolvers();
  const session = {
    admit: async () => ({ kind: 'run', logging: true }),
    settle: async () => {
      if (stage === 'settle') { entered.resolve(); await held.promise; }
      return { kind: 'recorded', blocks: [] };
    },
  };
  const observer = installUsageLogging(protocol, { ready: async () => true }, () => session, () => 'en');
  protocol.setRequestHandler(CallToolRequestSchema, async request => {
    if (request.params.name === 'usage_export_sek') await observer.settle();
    else if (stage === 'handler') { entered.resolve(); await held.promise; }
    return { content: [] };
  });
  const ordinary = handler({ method: 'tools/call', params: { name: 'own_work_read' } }, {});
  await entered.promise;
  let exported = false;
  const copy = handler({ method: 'tools/call', params: { name: 'usage_export_sek' } }, {}).then(() => { exported = true; });
  await new Promise(resolve => setTimeout(resolve, 20));
  const beforeRelease = exported;
  held.resolve(); await Promise.all([ordinary, copy]);
  assert.equal(beforeRelease, stage === 'handler', 'only submitted logging facts belong to the drain');
});
