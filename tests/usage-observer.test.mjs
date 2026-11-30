import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { UsageStore, UsageSession } from '../dist/usage-log.js';
import { acquireUsageLock } from '../dist/usage-lock.js';
import { installUsageLogging } from '../dist/usage-observer.js';
import { publishedUsageEdit } from '../dist/usage-observation.js';
import { installShellCredentialGuard } from '../dist/launch-route.js';
import { DeliveryError } from '../dist/errors.js';
import { temporaryDirectory } from './helpers.mjs';

const fabricatedServiceVersion = '0.0.0';
// Observer assertions need deterministic reminder acquisition. Native I/O can
// exceed its 50 ms budget without contention; dedicated lock tests cover that.
const reminderLock = async (path, options) => options.budgetMs === 50
  ? Object.assign(async () => {}, { verify: async () => {} }) : acquireUsageLock(path, options);

async function fixture(t, refused = false) {
  const directory = await temporaryDirectory(t, 'sek-usage-observer-');
  const session = new UsageSession(new UsageStore(directory, directory, async () => true), 'shell', 'NOVA', fabricatedServiceVersion);
  const server = new McpServer({ name: 'fiction', version: '1' });
  installUsageLogging(server.server, session);
  if (refused) installShellCredentialGuard(server.server, async () => { throw new DeliveryError('SHELL_CREDENTIAL_INVALID', 'Fixed refusal.'); });
  server.registerTool('own_work_create', {}, async () => {
    publishedUsageEdit('added', 'own-work');
    return { structuredContent: { ok: true }, content: [{ type: 'text', text: 'Fabricated result' }] };
  });
  server.server.oninitialized = () => { void session.open(); };
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'NOVA', version: '1' });
  t.after(() => client.close()); await server.connect(b); await client.connect(a);
  const rows = async () => {
    const files = (await readdir(directory)).filter(name => name.startsWith('usage-'));
    return (await Promise.all(files.map(name => readFile(join(directory, name), 'utf8')))).flatMap(text => text.trim().split('\n').filter(Boolean).map(JSON.parse));
  };
  return { server, client, rows, session };
}

test('a connection with no tool call has open and close, with zero calls', async t => {
  const f = await fixture(t); f.session.endReason = 'closed'; await f.client.close(); await f.server.close();
  const values = await f.rows();
  assert.deepEqual(values.map(row => row.kind), ['connection.open', 'connection.close']);
  assert.equal(values[1].calls, 0); assert.equal(values[1].end, 'closed');
});

test('usage observes credential refusals outside the guard without changing the reply', async t => {
  const f = await fixture(t, true);
  const reply = await f.client.callTool({ name: 'own_work_create', arguments: {} });
  assert.equal(reply.structuredContent.code, 'SHELL_CREDENTIAL_INVALID');
  await f.client.close(); await f.server.close();
  const values = await f.rows(), call = values.find(row => row.kind === 'call');
  assert.equal(call.outcome, 'error'); assert.ok(call.resultBytes > 0);
  assert.equal(call.resultBytes, Buffer.byteLength(JSON.stringify(reply)));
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

test('calls before eligibility are excluded from the connection count', async t => {
  const directory = await temporaryDirectory(t, 'sek-usage-count-'); let allowed = false;
  const session = new UsageSession(new UsageStore(directory, directory, async () => allowed), 'client', 'NOVA', fabricatedServiceVersion);
  await session.call('own_work_read', 'error', 'NOT_FOUND', 1, 1);
  await session.call('own_work_read', 'error', 'NOT_FOUND', 1, 1);
  allowed = true;
  await session.call('own_work_read', 'ok', 'OK', 1, 1); await session.close('closed');
  const values = (await Promise.all((await readdir(directory)).filter(name => name.startsWith('usage-')).map(name => readFile(join(directory, name), 'utf8'))))
    .flatMap(text => text.trim().split('\n').filter(Boolean).map(JSON.parse));
  assert.equal(values.at(-1).calls, 1);
});

test('a reply without content leaves the reminder due until a block can be attached', async t => {
  const { CallToolRequestSchema } = await import('@modelcontextprotocol/sdk/types.js');
  const directory = await temporaryDirectory(t, 'sek-usage-reminder-attachment-');
  const session = new UsageSession(new UsageStore(directory, directory, async () => true, undefined, Date.now, undefined, reminderLock), 'shell', 'NOVA', fabricatedServiceVersion);
  let handler;
  const protocol = { setRequestHandler: (_schema, value) => { handler = value; }, connect: async () => {} };
  const observer = installUsageLogging(protocol, session, async () => 'Fabricated reminder.');
  t.after(async () => { await observer.flush(); await session.store.flush(); });
  let content = false;
  protocol.setRequestHandler(CallToolRequestSchema, async () => content ? { content: [] } : { structuredContent: { ok: true } });
  const request = { method: 'tools/call', params: { name: 'own_work_read' } };
  assert.equal((await handler(request, {})).content, undefined);
  await observer.flush();
  assert.equal(await session.store.reminderDue(), true);
  content = true;
  assert.deepEqual((await handler(request, {})).content, [{ type: 'text', text: 'Fabricated reminder.' }]);
  assert.equal(await session.store.reminderDue(), false);
  await observer.flush(); await session.store.flush();
});

for (const refused of [false, true]) test(`a reminder mark ${refused ? 'refusal' : 'failure'} leaves every reply without the block`, async t => {
  const { CallToolRequestSchema } = await import('@modelcontextprotocol/sdk/types.js');
  const directory = await temporaryDirectory(t, 'sek-usage-reminder-mark-');
  let now = Date.now();
  const store = new UsageStore(directory, directory, async () => true, async () => {}, () => now, undefined, reminderLock);
  await store.control(async () => {});
  const session = new UsageSession(store, 'client', 'NOVA', fabricatedServiceVersion);
  let handler, marks = 0;
  const protocol = { setRequestHandler: (_schema, value) => { handler = value; }, connect: async () => {} };
  const observer = installUsageLogging(protocol, session, async () => 'Fabricated reminder.');
  t.after(async () => { await observer.flush(); await store.flush(); });
  store.markReminder = async () => { marks++; if (refused) return false; throw Object.assign(Error('Fabricated transient failure'), { code: 'EIO' }); };
  const reply = { content: [{ type: 'text', text: 'Fabricated result.' }] };
  protocol.setRequestHandler(CallToolRequestSchema, async () => reply);
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.deepEqual(await handler({ method: 'tools/call', params: { name: 'own_work_read' } }, {}), reply);
    await observer.flush();
  }
  assert.equal(marks, refused ? 2 : 1, 'a thrown mark failure backs off; a refused mark remains due');
  now += 60_000;
  assert.deepEqual(await handler({ method: 'tools/call', params: { name: 'own_work_read' } }, {}), reply);
  await observer.flush();
  assert.equal(marks, refused ? 3 : 2); assert.equal(await store.reminderDue(), true);
});

for (const stallAt of [2, 3]) test(`shutdown bounds the whole drain when the ${stallAt === 2 ? 'call' : 'close'} append never settles`, { timeout: 5000 }, async () => {
  const { CallToolRequestSchema } = await import('@modelcontextprotocol/sdk/types.js');
  let queued = Promise.resolve(), appends = 0, handler;
  const stalled = Promise.withResolvers();
  const store = {
    canRecord: async () => true,
    append: () => queued = queued.then(() => {
      if (++appends === stallAt) { stalled.resolve(); return new Promise(() => {}); }
      return 'recorded';
    }),
  };
  const session = new UsageSession(store, 'client', 'NOVA', fabricatedServiceVersion);
  await session.open();
  const protocol = { setRequestHandler: (_schema, value) => { handler = value; }, connect: async () => {} };
  installUsageLogging(protocol, session);
  protocol.setRequestHandler(CallToolRequestSchema, async () => ({ content: [] }));
  const transport = { close: async () => {} };
  await protocol.connect(transport);
  await handler({ method: 'tools/call', params: { name: 'own_work_read' } }, {});
  const started = performance.now(), shutdown = transport.close();
  await stalled.promise;
  let watchdog;
  try {
    await Promise.race([shutdown, new Promise((_, reject) => {
      watchdog = setTimeout(() => reject(Error('Shutdown exceeded the shared deadline')), 3000);
    })]);
  } finally { clearTimeout(watchdog); }
  assert.ok(performance.now() - started < 3000);
});
