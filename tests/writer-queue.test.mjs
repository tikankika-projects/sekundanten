import { workspaceReadRef } from '../dist/workspace-read.js';
import { testTime } from './time.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { readFile, writeFile, mkdir, readdir, rename, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import { acquireLock } from '../dist/writer-lock.js';
import { retryFilesystem } from '../dist/platform.js';
import { refusalTexts, saveOutcomeUnknown, courseDestinationRefused } from '../dist/person-texts.js';
import { cleanupAfterTest, drainStdioStderr, fixture, hash, rows, temporaryDirectory, writerReplyDiagnostic as replyJSON } from './helpers.mjs';

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const flush = () => new Promise(setImmediate);
async function until(check, message, limit = 10_000) {
  const end = performance.now() + testTime(limit);
  while (!await check()) { assert.ok(performance.now() < end, message); await pause(10); }
}

async function queueModel() {
  // Observe the actual compiled module's private map without adding a product inspection API.
  const base = pathToFileURL(resolve('dist/writer-lock.js'));
  const source = (await readFile(base, 'utf8')).replace(/from '([.][^']+)'/g, (_, specifier) => `from '${new URL(specifier, base).href}'`);
  const module = await import('data:text/javascript;base64,' + Buffer.from(source +
    '\nexport const observedQueues = typeof queuedLocks === "undefined" ? undefined : queuedLocks;\n//' + randomUUID()).toString('base64'));
  assert.equal(typeof module.acquireQueuedLock, 'function', 'The queue wrapper must be exported');
  const state = { clock: 0, scheduled: 0, cancelled: 0, starts: [], releases: 0, verified: 0 }, timers = new Map();
  const options = { platform: 'win32', now: () => state.clock,
    setTimer: (action, ms) => { const timer = { action, at: state.clock + ms }; timers.set(timer, timer); state.scheduled++; return timer; },
    clearTimer: timer => { timers.delete(timer); state.cancelled++; },
    acquire: async (_helper, pathname, settings) => {
      state.starts.push({ pathname, at: state.clock, settings });
      return Object.assign(async () => { state.releases++; }, { verify: () => { state.verified++; } });
    } };
  return { state, options, timers, queues: module.observedQueues,
    acquire: (path = '/fabricated/queue.lock', extra = {}) => module.acquireQueuedLock('fabricated.py', path, { ...options, ...extra }),
    advance(ms, fire = true) {
      state.clock += ms;
      if (fire) for (const timer of [...timers.values()].sort((a, b) => a.at - b.at))
        if (timer.at <= state.clock && timers.delete(timer)) timer.action();
    } };
}

test('writer queue is FIFO across stores sharing a path and passes verification through', async () => {
  const f = await queueModel(), order = [];
  const backend = number => (...args) => { order.push(number); return f.options.acquire(...args); };
  const first = await f.acquire('/fabricated/queue.lock', { acquire: backend(1) });
  const second = f.acquire('/fabricated/queue.lock', { acquire: backend(2) }), third = f.acquire('/fabricated/queue.lock', { acquire: backend(3) });
  assert.equal(f.state.starts.length, 1); assert.equal(f.queues.size, 1);
  await first.verify(); assert.equal(f.state.verified, 1);
  await first(); await flush(); assert.deepEqual(order, [1, 2]); const b = await second;
  assert.equal(f.state.starts.length, 2); assert.equal(f.timers.size, 1);
  await b(); const c = await third;
  assert.equal(f.state.starts.length, 3); assert.deepEqual(order, [1, 2, 3]); await c();
  assert.equal(f.queues.size, 0); assert.equal(f.timers.size, 0); assert.equal(f.state.releases, 3);
});

test('writer queue gives each backend its unchanged five-second window at its turn', async () => {
  const f = await queueModel(), first = await f.acquire();
  const stat = { dev: 1n, ino: 1n, nlink: 1n, isDirectory: () => true, isSymbolicLink: () => false };
  let attempts = 0;
  const second = f.acquire('/fabricated/queue.lock', { platform: 'win32', acquire: acquireLock,
    node: { component: async () => stat, inspect: async () => ({ ...stat, isFile: () => true }),
      opener: async () => { assert.ok(++attempts < 1000); throw Object.assign(Error('Fabricated outside holder'), { code: 'EBUSY' }); },
      pause: async ms => { f.state.clock += ms; } } });
  const refused = assert.rejects(second, { code: 'WRITER_BUSY', effect: 'none' });
  f.advance(20_000); assert.equal(attempts, 0);
  await first(); await refused;
  assert.equal(f.state.clock, 25_000); assert.ok(attempts > 1); assert.equal(f.queues.size, 0); assert.equal(f.timers.size, 0);
});

for (const fire of [true, false]) test(`an expired queue place is skipped and a later waiter progresses (timer fires: ${fire})`, async () => {
  const f = await queueModel(), first = await f.acquire(), second = f.acquire();
  const refused = assert.rejects(second, { code: 'WRITER_BUSY', effect: 'none' });
  f.advance(10_000); const third = f.acquire();
  f.advance(20_001, fire); await first(); await refused;
  const next = await third; assert.equal(f.state.starts.length, 2); await next();
  assert.equal(f.queues.size, 0); assert.equal(f.timers.size, 0);
});

test('a failed acquisition advances the writer queue', async () => {
  const f = await queueModel(), gate = Promise.withResolvers(), failure = Error('Fabricated acquisition failure');
  const first = f.acquire('/fabricated/queue.lock', { acquire: () => gate.promise });
  const refused = assert.rejects(first, error => error === failure), second = f.acquire();
  gate.reject(failure); await refused; const next = await second; await next();
  assert.equal(f.queues.size, 0); assert.equal(f.timers.size, 0);
});

test('a throwing release completes once before the next queue turn begins', async () => {
  const f = await queueModel(), gate = Promise.withResolvers(), failure = Error('Fabricated release failure'); let closes = 0;
  const first = await f.acquire('/fabricated/queue.lock', { acquire: async () => Object.assign(() => { closes++; return gate.promise; }, { verify() {} }) });
  const second = f.acquire(), a = first(), b = first();
  const rejectedA = assert.rejects(a, error => error === failure), rejectedB = assert.rejects(b, error => error === failure);
  await flush(); assert.equal(closes, 1); assert.equal(f.state.starts.length, 0);
  gate.reject(failure); await Promise.all([rejectedA, rejectedB]); const next = await second; await next();
  assert.equal(closes, 1); assert.equal(f.queues.size, 0); assert.equal(f.timers.size, 0);
});

test('an empty writer queue starts immediately without a timer and removes its map entry', async () => {
  const f = await queueModel(), pending = f.acquire();
  assert.equal(f.state.starts.length, 1); assert.equal(f.state.scheduled, 0);
  const release = await pending; await release(); await release();
  assert.equal(f.state.releases, 1); assert.equal(f.queues.size, 0); assert.equal(f.state.cancelled, 0);
  const again = await f.acquire(); assert.equal(f.state.scheduled, 0); await again(); assert.equal(f.queues.size, 0);
});

test('different writer paths have independent queue turns', async () => {
  const f = await queueModel(), first = await f.acquire('/fabricated/a.lock'), second = await f.acquire('/fabricated/b.lock');
  assert.equal(f.state.starts.length, 2); assert.equal(f.state.scheduled, 0);
  await first(); await second(); assert.equal(f.queues.size, 0);
});

for (const platform of ['win32', 'linux']) test(`case variants share a writer queue only on Windows: ${platform}`, async () => {
  const f = await queueModel(), first = await f.acquire('/Fabricated/Queue.lock', { platform });
  const second = f.acquire('/fabricated/queue.lock', { platform });
  await flush(); assert.equal(f.state.starts.length, platform === 'win32' ? 1 : 2);
  assert.equal(f.queues.size, platform === 'win32' ? 1 : 2);
  await first(); const next = await second; await next();
  assert.equal(f.queues.size, 0); assert.equal(f.timers.size, 0);
});

async function stdioStudy(t) {
  const parent = await temporaryDirectory(t, 'sek-writer-queue-'), allowed = join(parent, 'allowed'), root = join(allowed, 'study');
  await mkdir(allowed);
  const bundle = await fixture(); cleanupAfterTest(t, async () => { const { rm } = await import('node:fs/promises'); await rm(bundle.root, { recursive: true, force: true }); });
  const mode = join(parent, 'mode'), ready = join(parent, 'held'), release = join(parent, 'release'), arrivals = join(parent, 'arrivals');
  const queued = join(parent, 'queued'), completed = join(parent, 'completed'), responses = join(parent, 'responses');
  const preload = join(parent, 'queue-observer.mjs');
  await writeFile(preload, `
    import { OwnWorkStore } from ${JSON.stringify(pathToFileURL(resolve('dist/own-work-store.js')).href)};
    import { StdioTransport } from ${JSON.stringify(pathToFileURL(resolve('dist/stdio-transport.js')).href)};
    import { McpServer } from ${JSON.stringify(import.meta.resolve('@modelcontextprotocol/sdk/server/mcp.js'))};
    import { readFile, writeFile, appendFile, access } from 'node:fs/promises';
    import { appendFileSync } from 'node:fs';
    import { createRequire, syncBuiltinESMExports } from 'node:module';
    import { setTimeout as pause } from 'node:timers/promises';
    const timers = createRequire(import.meta.url)('node:timers'), schedule = timers.setTimeout;
    timers.setTimeout = function(action, ms, ...args) {
      if (new Error().stack.includes('/dist/writer-lock.js:')) appendFileSync(${JSON.stringify(queued)}, 'queued\\n');
      return schedule(action, ms, ...args);
    };
    syncBuiltinESMExports();
    const register = McpServer.prototype.registerTool;
    McpServer.prototype.registerTool = function(name, config, callback) {
      return register.call(this, name, config, async (args, ...rest) => {
        const result = await callback(args, ...rest);
        if (args?.operationId) await appendFile(${JSON.stringify(completed)}, JSON.stringify({ name, operationId: args.operationId }) + '\\n');
        return result;
      });
    };
    const send = StdioTransport.prototype.send;
    StdioTransport.prototype.send = async function(message) {
      const result = await send.call(this, message);
      if ('result' in message || 'error' in message) await appendFile(${JSON.stringify(responses)}, JSON.stringify({ id: message.id }) + '\\n');
      return result;
    };
    const lock = OwnWorkStore.prototype.lock;
    OwnWorkStore.prototype.lock = async function(...args) {
      const mode = await readFile(${JSON.stringify(mode)}, 'utf8').catch(() => '');
      await appendFile(${JSON.stringify(arrivals)}, 'arrival\\n');
      const release = await lock.apply(this, args);
      if (mode === 'slow') await pause(2000);
      if (mode === 'hold') {
        await writeFile(${JSON.stringify(ready)}, 'held');
        while (!await access(${JSON.stringify(release)}).then(() => true, () => false)) await pause(10);
      }
      return release;
    };
  `);
  const client = new Client({ name: 'fabricated-queue-proof', version: '1' });
  const transport = new StdioClientTransport({ command: process.execPath, stderr: 'pipe',
    args: ['--import', pathToFileURL(preload).href, resolve('dist/index.js'), '--bundle', bundle.path, '--workspace-parent', allowed, '--log-dir', join(parent, 'logs')],
    env: { ...process.env, SEKUNDANTEN_STATE_DIR: join(parent, 'state') } });
  cleanupAfterTest(t, async () => { await writeFile(release, '').catch(() => {}); await client.close(); }, 'close');
  const stderr = drainStdioStderr(transport);
  await client.connect(transport);
  t.after(() => { if (stderr().bytes) t.diagnostic(JSON.stringify(stderr())); });
  const call = async (name, args = {}, options = {}) => {
    const reply = await client.callTool({ name, arguments: args }, undefined, { timeout: testTime(60_000), ...options });
    assert.ok(reply.structuredContent, replyJSON(reply)); return reply.structuredContent;
  };
  const proposal = await call('init_workspace_sek', { location: root }), made = await call('init_workspace_sek', { location: root, confirm: proposal.confirmation.token });
  assert.equal(made.ok, true, replyJSON(made));
  const described = await call('sekundanten_start'); assert.equal(described.ok, true, replyJSON(described));
  return { parent, root, mode, ready, release, arrivals, queued, completed, responses, client, transport, call, workspace: described.workspaceRef,
    under: workspaceReadRef('Osorterat') };
}

test('one real stdio server confirms parallel creates and imports beyond five seconds on their first attempt', { timeout: testTime(120_000) }, async t => {
  const f = await stdioStudy(t); await writeFile(f.mode, 'slow');
  const creates = Array.from({ length: 2 }, (_, index) => ({ operationId: randomUUID(), title: `Fabricated queued create ${index}`, text: `Fabricated queued body ${index}.\n` }));
  const imports = Array.from({ length: 2 }, (_, index) => ({ operationId: randomUUID(), under: f.under, name: `Fabricated queued import ${index}.txt`,
    mediaType: 'text/plain', content: Buffer.from(`Fabricated queued import bytes ${index}.\n`).toString('base64') }));
  const started = performance.now();
  const replies = await Promise.all([...creates.map(request => f.call('own_work_create', request)), ...imports.map(request => f.call('material_add_sek', request))]);
  const busy = replies.filter(reply => reply.code === 'WRITER_BUSY' || reply.code === 'BUSY');
  t.diagnostic(JSON.stringify({ firstAttempts: replies.length, busyRefusals: busy.length, codes: replies.map(reply => reply.code ?? null) }));
  assert.equal(busy.length, 0, replyJSON(replies));
  for (const reply of replies) assert.equal(reply.ok, true, replyJSON(reply));
  assert.ok(performance.now() - started >= 8000, 'Four forced two-second holds exceed the five-second backend window');

  assert.equal((await readdir(join(f.root, 'Eget material'))).length, creates.length);
  const importedNames = await readdir(join(f.root, 'Osorterat'));
  assert.equal(importedNames.filter(name => !name.endsWith('.ps.json')).length, imports.length);
  assert.equal(importedNames.filter(name => name.endsWith('.ps.json')).length, imports.length);
  for (const [index, request] of creates.entries()) {
    const saved = replies[index]; assert.equal(saved.state, 'confirmed', replyJSON(saved));
    const bytes = await readFile(join(f.root, saved.folder, saved.name)); assert.equal(hash(bytes), saved.revision, replyJSON(saved));
    const read = await f.call('own_work_read', { target: saved.target }); assert.equal(read.ok, true, replyJSON(read));
    assert.equal(read.document.blocks[0].text, request.text, replyJSON(read));
  }
  for (const [index, request] of imports.entries()) {
    const reply = replies[creates.length + index], bytes = await readFile(join(f.root, 'Osorterat', reply.receipt.name));
    assert.deepEqual(bytes, Buffer.from(request.content, 'base64'), replyJSON(reply)); assert.equal(hash(bytes), reply.receipt.revision, replyJSON(reply));
  }
});

const createRequest = title => ({ operationId: randomUUID(), title, text: 'Fabricated queue-bound body.\n' });
const lines = path => readFile(path, 'utf8').then(text => text.trim().split('\n').filter(Boolean), error => { if (error.code === 'ENOENT') return []; throw error; });
const waitingRows = path => rows(path, { completeLinesOnly: true }).catch(error => { if (error.code === 'ENOENT') return []; throw error; });

test('real queued calls expire by thirty seconds without writing and do not block the following place', { timeout: testTime(60_000) }, async t => {
  const f = await stdioStudy(t); await writeFile(f.mode, 'hold');
  const firstRequest = createRequest('Fabricated held first'), first = f.call('own_work_create', firstRequest); first.catch(() => {});
  await until(() => readFile(f.ready, 'utf8').then(() => true, () => false), 'The first request must hold its real writer');
  const before = await readdir(join(f.root, 'Eget material')), started = performance.now();
  const second = f.call('own_work_create', createRequest('Fabricated expired second'));
  const third = f.call('material_add_sek', { operationId: randomUUID(), under: f.under, name: 'Fabricated expired import.txt',
    mediaType: 'text/plain', content: Buffer.from('Fabricated expired bytes.\n').toString('base64') });
  const pending = Promise.all([second, third]); pending.catch(() => {});
  await until(async () => (await lines(f.queued)).length === 2, 'Both later requests must reach the actual queue timer');
  const replies = await pending, milliseconds = performance.now() - started;
  // Fifteen seconds of slack includes transport scheduling and filesystem checks before queue arrival.
  assert.ok(milliseconds >= 29_000 && milliseconds <= 45_000, `Queue expiry took ${milliseconds} ms, bound 30000 + 15000 ms`);
  assert.equal(replies[0].code, 'WRITER_BUSY', replyJSON(replies[0]));
  assert.equal(replies[1].code, 'BUSY', replyJSON(replies[1]));
  assert.equal(replies[1].reason.code, 'WRITER_BUSY', replyJSON(replies[1]));
  assert.deepEqual(replies[1].personTexts, refusalTexts.WRITER_BUSY, replyJSON(replies[1]));
  for (const reply of replies) assert.equal(reply.effect, 'none', replyJSON(reply));
  assert.deepEqual(await readdir(join(f.root, 'Eget material')), before, 'Expired requests publish no document');
  assert.deepEqual(await readdir(join(f.root, 'Osorterat')), [], 'Expired requests publish no import');
  t.diagnostic(JSON.stringify({ queuedRefusals: replies.length, milliseconds: Math.round(milliseconds), codes: replies.map(reply => ({ code: reply.code, effect: reply.effect })) }));
  await writeFile(f.release, ''); const saved = await first; assert.equal(saved.state, 'confirmed', replyJSON(saved));
  const next = await f.call('own_work_create', createRequest('Fabricated after expiry')); assert.equal(next.state, 'confirmed', replyJSON(next));
  assert.deepEqual((await readdir(join(f.root, 'Eget material'))).sort(), [saved.name, next.name].sort());
});

test('a client timeout while queued still saves once and lookup and replay recover its dropped reply', { timeout: testTime(90_000) }, async t => {
  const f = await stdioStudy(t); await writeFile(f.mode, 'hold');
  const first = f.call('own_work_create', createRequest('Fabricated cancellation holder')); first.catch(() => {});
  await until(() => readFile(f.ready, 'utf8').then(() => true, () => false), 'The first request must hold its real writer');
  const request = createRequest('Fabricated cancelled queued save'), received = new Set();
  let requestId, cancellationSent = false;
  const send = f.transport.send.bind(f.transport), receive = f.transport.onmessage;
  f.transport.send = async (message, ...args) => {
    if (requestId === undefined && message.method === 'tools/call' && message.params.arguments?.operationId === request.operationId) requestId = message.id;
    const result = await send(message, ...args);
    if (message.method === 'notifications/cancelled' && message.params.requestId === requestId) cancellationSent = true;
    return result;
  };
  f.transport.onmessage = message => { if ('result' in message || 'error' in message) received.add(message.id); receive?.(message); };
  const timeout = assert.rejects(f.call('own_work_create', request, { timeout: 8000 }), { code: ErrorCode.RequestTimeout });
  timeout.catch(() => {});
  await until(async () => (await lines(f.queued)).length === 1, 'The timed request must reach the queue before its client timeout', 6000);
  assert.equal(cancellationSent, false, 'The request is queued while its client is still waiting');
  await timeout; await until(() => cancellationSent, 'The SDK must send actual cancellation');
  assert.deepEqual(await readdir(join(f.root, 'Eget material')), [], 'The cancelled request has not yet had its turn');
  const pendingLookup = await f.call('operation_lookup_sek', { operationId: request.operationId });
  assert.equal(pendingLookup.code, 'UNKNOWN', replyJSON(pendingLookup));
  assert.equal(pendingLookup.effect, 'unknown', replyJSON(pendingLookup));
  assert.deepEqual(pendingLookup.personTexts, saveOutcomeUnknown, replyJSON(pendingLookup));
  assert.equal(pendingLookup.actions[0].args.operationId, request.operationId, replyJSON(pendingLookup));
  const pendingNative = await f.call('own_work_operation_read', { operationId: request.operationId,
    target: { serviceId: 'sekundanten', workspaceId: f.workspace.slice('workspace:'.length), objectId: randomUUID() } });
  assert.equal(pendingNative.code, 'UNKNOWN', replyJSON(pendingNative));
  assert.equal(pendingNative.effect, 'unknown', replyJSON(pendingNative));
  assert.equal(pendingNative.state, 'unknown', replyJSON(pendingNative));
  assert.deepEqual(pendingNative.personTexts, saveOutcomeUnknown, replyJSON(pendingNative));
  assert.equal(pendingNative.actions[0].args.operationId, request.operationId, replyJSON(pendingNative));
  await writeFile(f.release, ''); const held = await first; assert.equal(held.state, 'confirmed', replyJSON(held));
  await until(async () => (await waitingRows(f.completed)).some(row => row.name === 'own_work_create' && row.operationId === request.operationId), 'The cancelled queued writer handler must actually complete');
  const lookup = await f.call('operation_lookup_sek', { operationId: request.operationId });
  assert.equal(lookup.state, 'confirmed', replyJSON(lookup));
  const replay = await f.call('own_work_create', request); assert.equal(replay.state, 'confirmed', replyJSON(replay));
  assert.deepEqual(replay.receipt, lookup.receipt, replyJSON([lookup, replay]));
  const sent = (await lines(f.responses)).map(JSON.parse);
  assert.ok(requestId !== undefined); assert.equal(received.has(requestId), false);
  assert.equal(sent.some(row => row.id === requestId), false, 'The SDK suppresses the cancelled handler reply before transport.send');
  assert.deepEqual((await readdir(join(f.root, 'Eget material'))).sort(), [held.name, replay.name].sort(), 'The timed operation produced exactly one file');
  const read = await f.call('own_work_read', { target: replay.target }); assert.equal(read.ok, true, replyJSON(read));
  assert.equal(read.document.blocks[0].text, request.text, replyJSON(read));
  assert.equal(hash(await readFile(join(f.root, replay.folder, replay.name))), replay.revision, replyJSON(replay));
  t.diagnostic('Queued client timeout: handler saved; SDK suppressed its reply; lookup and replay share one receipt and one file.');
});

async function queueCourse(f) {
  const request = { workspaceRef: f.workspace, name: 'Fabricated queued course', operationId: randomUUID() };
  const asked = await f.call('init_course', request);
  const made = await f.call('init_course', { ...request, confirm: asked.confirmation.token });
  assert.equal(made.ok, true, replyJSON(made));
  return { course: made.course.folder, folder: 'notes' };
}

for (const tool of ['own_work_create', 'course_folder_create']) test(`a queued course ${tool} stays UNKNOWN after client timeout then yields one receipt`, { timeout: testTime(90_000) }, async t => {
  const f = await stdioStudy(t), location = await queueCourse(f);
  await writeFile(f.mode, 'hold');
  const holder = f.call('own_work_create', createRequest('Fabricated course queue holder')); holder.catch(() => {});
  await until(() => readFile(f.ready, 'utf8').then(() => true, () => false), 'The workspace writer must hold the shared lock');
  const request = tool === 'own_work_create' ? { ...location, ...createRequest('Fabricated timed course save') }
    : { ...location, name: 'Fabricated timed course folder', operationId: randomUUID() };
  let requestId, cancelled = false;
  const received = new Set(), send = f.transport.send.bind(f.transport), receive = f.transport.onmessage;
  f.transport.send = async (message, ...args) => {
    if (requestId === undefined && message.method === 'tools/call' && message.params.arguments?.operationId === request.operationId) requestId = message.id;
    const result = await send(message, ...args);
    if (message.method === 'notifications/cancelled' && message.params.requestId === requestId) cancelled = true;
    return result;
  };
  f.transport.onmessage = message => { if ('result' in message || 'error' in message) received.add(message.id); receive?.(message); };
  const timeout = assert.rejects(f.call(tool, request, { timeout: 8000 }), { code: ErrorCode.RequestTimeout }); timeout.catch(() => {});
  await until(async () => (await lines(f.queued)).length === 1, 'The course writer must queue behind the workspace writer', 6000);
  assert.equal(cancelled, false); await timeout; await until(() => cancelled, 'The client must send actual cancellation');
  const directory = join(f.root, location.course, location.folder);
  assert.deepEqual(await readdir(directory), [], 'The course writer has not had its turn');
  const target = { serviceId: 'sekundanten', workspaceId: f.workspace.slice('workspace:'.length), objectId: randomUUID() };
  for (const [name, args] of [['operation_lookup_sek', { operationId: request.operationId }],
    ['own_work_operation_read', { ...location, operationId: request.operationId, target }]]) {
    const pending = await f.call(name, args);
    assert.equal(pending.code, 'UNKNOWN', replyJSON(pending)); assert.equal(pending.effect, 'unknown', replyJSON(pending));
    assert.deepEqual(pending.personTexts, saveOutcomeUnknown, replyJSON(pending));
    assert.equal(pending.actions[0].args.operationId, request.operationId, replyJSON(pending));
  }
  await writeFile(f.release, ''); assert.equal((await holder).state, 'confirmed');
  await until(async () => (await waitingRows(f.completed)).some(row => row.name === tool && row.operationId === request.operationId), 'The timed course writer must actually settle');
  const lookup = await f.call('operation_lookup_sek', { operationId: request.operationId });
  assert.equal(lookup.state, 'confirmed', replyJSON(lookup));
  const replay = await f.call(tool, request); assert.equal(replay.state, 'confirmed', replyJSON(replay));
  assert.deepEqual(replay.receipt, lookup.receipt, replyJSON([lookup, replay]));
  assert.equal(lookup.receipt.course, location.course); assert.equal(lookup.receipt.folder, location.folder);
  assert.deepEqual(await readdir(directory), [replay.name], 'The cancelled operation creates exactly one file or folder');
  if (tool === 'own_work_create') {
    const read = await f.call('own_work_read', { ...location, target: replay.target });
    assert.equal(read.ok, true, replyJSON(read)); assert.equal(read.document.blocks[0].text, request.text, replyJSON(read));
    assert.equal(hash(await readFile(join(directory, replay.name))), replay.revision, replyJSON(replay));
  } else assert.deepEqual(await readdir(join(directory, replay.name)), []);
  assert.equal((await readdir(join(f.root, 'Eget material'))).length, 1);
  assert.ok(requestId !== undefined); assert.equal(received.has(requestId), false);
  assert.equal((await lines(f.responses)).map(JSON.parse).some(row => row.id === requestId), false, 'The SDK drops the cancelled reply');
});

test('one real server queues course saves, folder creation and workspace saving beyond five seconds with zero busy replies', { timeout: testTime(120_000) }, async t => {
  const f = await stdioStudy(t), location = await queueCourse(f);
  await writeFile(f.mode, 'slow');
  const requests = [
    ['own_work_create', { ...location, ...createRequest('Fabricated parallel course first') }],
    ['course_folder_create', { ...location, name: 'Fabricated parallel folder', operationId: randomUUID() }],
    ['own_work_create', { ...location, ...createRequest('Fabricated parallel course second') }],
    ['own_work_create', createRequest('Fabricated parallel workspace save')],
  ];
  const started = performance.now(), replies = await Promise.all(requests.map(([name, request]) => f.call(name, request)));
  const busy = replies.filter(reply => reply.code === 'WRITER_BUSY' || reply.code === 'BUSY');
  t.diagnostic(JSON.stringify({ firstAttempts: replies.length, busyRefusals: busy.length, milliseconds: Math.round(performance.now() - started) }));
  assert.equal(busy.length, 0, replyJSON(replies));
  for (const reply of replies) { assert.equal(reply.ok, true, replyJSON(reply)); assert.equal(reply.state, 'confirmed', replyJSON(reply)); }
  assert.ok(performance.now() - started >= 8000, 'All four two-second holds share the same queue');
  const directory = join(f.root, location.course, location.folder);
  assert.deepEqual((await readdir(directory)).sort(), [replies[0].name, replies[1].name, replies[2].name].sort());
  assert.deepEqual(await readdir(join(directory, replies[1].name)), []);
  assert.deepEqual(await readdir(join(f.root, 'Eget material')), [replies[3].name]);
  assert.deepEqual(await readdir(join(f.root, 'Osorterat')), []);
  for (const index of [0, 2, 3]) {
    const saved = replies[index], request = requests[index][1];
    const read = await f.call('own_work_read', { ...(index === 3 ? {} : location), target: saved.target });
    assert.equal(read.ok, true, replyJSON(read)); assert.equal(read.document.blocks[0].text, request.text, replyJSON(read));
    assert.equal(hash(await readFile(join(f.root, saved.folder, saved.name))), saved.revision, replyJSON(saved));
  }
});

for (const tool of ['own_work_create', 'course_folder_create']) for (const change of ['removed folder', 'renamed course'])
  test(`a queued course ${tool} refuses a ${change} without saving and releases its lock`, { timeout: testTime(60_000) }, async t => {
    const f = await stdioStudy(t), location = await queueCourse(f);
    await writeFile(f.mode, 'hold');
    const holder = f.call('own_work_create', createRequest('Fabricated changed course holder')); holder.catch(() => {});
    await until(() => readFile(f.ready, 'utf8').then(() => true, () => false), 'The workspace writer must hold the shared lock');
    const request = tool === 'own_work_create' ? { ...location, ...createRequest('Fabricated refused course save') }
      : { ...location, name: 'Fabricated refused course folder', operationId: randomUUID() };
    const pending = f.call(tool, request); pending.catch(() => {});
    await until(async () => (await lines(f.queued)).length === 1, 'The course writer must enter the actual queue before its destination changes');
    const moved = join(f.root, 'kurser', 'Fabricated moved queued course');
    if (change === 'removed folder') await rm(join(f.root, location.course, location.folder), { recursive: true });
    else await retryFilesystem(() => rename(join(f.root, location.course), moved));
    await writeFile(f.release, ''); assert.equal((await holder).state, 'confirmed');
    const reply = await pending;
    assert.equal(reply.effect, 'none', replyJSON(reply)); assert.equal(reply.code, 'COURSE_DESTINATION_REFUSED', replyJSON(reply));
    assert.deepEqual(reply.personTexts, courseDestinationRefused, replyJSON(reply));
    assert.equal(reply.message, courseDestinationRefused.sv, replyJSON(reply));
    assert.equal(reply.personView.firstSentence, '/personTexts', replyJSON(reply));
    const lookup = await f.call('operation_lookup_sek', { operationId: request.operationId });
    assert.equal(lookup.code, 'NOT_FOUND', replyJSON(lookup)); assert.equal(lookup.effect, 'none', replyJSON(lookup));
    if (change === 'renamed course') assert.deepEqual(await readdir(join(moved, location.folder)), []);
    else await assert.rejects(readdir(join(f.root, location.course, location.folder)), { code: 'ENOENT' });
    const next = await f.call('own_work_create', createRequest('Fabricated save after course refusal'), { timeout: testTime(10_000) });
    assert.equal(next.state, 'confirmed', replyJSON(next));
    assert.equal((await readdir(join(f.root, 'Eget material'))).length, 2, 'A later writer must acquire the released lock');
  });

async function outsideHolder(t, pathname) {
  const source = `import { acquireLock } from ${JSON.stringify(pathToFileURL(resolve('dist/writer-lock.js')).href)};
    const release = await acquireLock(${JSON.stringify(resolve('src/own-work-lock.py'))}, ${JSON.stringify(pathname)});
    process.stdout.write('held'); process.stdin.resume(); process.stdin.once('end', async () => { await release(); });`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', source], { stdio: ['pipe', 'pipe', 'pipe'] });
  let ready = false, stderr = ''; child.stdout.on('data', () => { ready = true; }); child.stderr.on('data', bytes => { stderr = (stderr + bytes).slice(-4096); });
  const ended = new Promise((resolve, reject) => { child.once('error', reject); child.once('close', (code, signal) => resolve({ code, signal })); }); ended.catch(() => {});
  cleanupAfterTest(t, async () => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); await ended; }, 'close');
  await until(() => ready, 'The outside process must acquire its real backend: ' + stderr);
  return { release: async () => { child.stdin.end(); assert.equal((await ended).code, 0, stderr); } };
}

test('a real outside process still gives a busy no-effect reply in under ten seconds', { timeout: testTime(30_000) }, async t => {
  const f = await stdioStudy(t), saved = await f.call('own_work_create', createRequest('Fabricated before outside holder'));
  assert.equal(saved.state, 'confirmed', replyJSON(saved));
  const before = await readdir(join(f.root, 'Eget material')), outside = await outsideHolder(t, join(f.root, '_system/own-work/journal/workspace.lock'));
  const started = performance.now(), reply = await f.call('own_work_create', createRequest('Fabricated refused by outside holder'));
  const milliseconds = performance.now() - started;
  assert.equal(reply.code, 'WRITER_BUSY', replyJSON(reply)); assert.equal(reply.effect, 'none', replyJSON(reply));
  assert.ok(milliseconds < 10_000, `Outside contention took ${milliseconds} ms: ${replyJSON(reply)}`);
  assert.deepEqual(await readdir(join(f.root, 'Eget material')), before); await outside.release();
  t.diagnostic(JSON.stringify({ outsideBusyMilliseconds: Math.round(milliseconds), code: reply.code, effect: reply.effect }));
});
