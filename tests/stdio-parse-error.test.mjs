import { testTime } from './time.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { cleanupAfterTest, methodReply, checkoutDiagnostics, fixture } from './helpers.mjs';

const marker = 'FABRICATED-STDIO-PRIVATE-MARKER';
const limit = 10 * 1024 * 1024;
const initialise = { jsonrpc: '2.0', id: 1, method: 'initialize', params: {
  protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'stdio-test', version: '1' },
} };
const parseError = { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } };
const invalidRequest = { jsonrpc: '2.0', id: 1, error: { code: -32600, message: 'Invalid Request' } };
const cancel = requestId => ({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId } });

function writeMessages(stream, messages) {
  return stream.write(messages.map(message => JSON.stringify(message)).join('\n') + '\n');
}

function stopOnTeardown(t, child) {
  cleanupAfterTest(t, async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const closed = new Promise(resolve => child.once('close', resolve));
    child.kill();
    await closed;
  }, 'close');
}

/** Parse newline-delimited replies; the returned function reads any unterminated remainder. */
function collectReplies(stream, replies, received = () => {}) {
  let pending = '';
  stream.on('data', chunk => {
    pending += chunk;
    let end;
    while ((end = pending.indexOf('\n')) !== -1) {
      replies.push(JSON.parse(pending.slice(0, end)));
      pending = pending.slice(end + 1);
    }
    received();
  });
  return () => pending;
}

async function diagnosticContents(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  return (await Promise.all(entries.map(entry => entry.isDirectory()
    ? diagnosticContents(join(directory, entry.name)) : readFile(join(directory, entry.name), 'utf8')))).join('');
}

const probes = [
  ['non-JSON', `${marker}\n`],
  ['truncated JSON', `{"jsonrpc":"2.0","probe":"${marker}"\n`],
  ['string', `${JSON.stringify(marker)}\n`],
  ['number', '42\n'],
  ['boolean', 'true\n'],
  ['null', 'null\n'],
  ['CRLF bad line', `${marker}\r\n`],
  ['consecutive bad lines', `${marker}\n{"probe":"${marker}"\n${JSON.stringify(marker)}\n`, 3],
  ['invalid UTF-8 inside an otherwise valid request', Buffer.concat([
    Buffer.from(`{"jsonrpc":"2.0","id":3,"method":"ping","params":{"probe":"${marker}`),
    Buffer.from([0xff]), Buffer.from('"}}\n'),
  ])],
  ['oversize line', `${marker}${'x'.repeat(limit)}\n`],
];

for (const [name, line, errorCount = 1] of probes) {
  test(`stdio rejects ${name} once without disclosure and continues`, { timeout: testTime(15000) }, async t => {
    const f = await fixture();
    cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
    const logs = await checkoutDiagnostics(t, 'stdio-parse-error');
    const child = spawn(process.execPath, [resolve('dist/index.js'), '--bundle', f.path, '--log-dir', logs], {
      cwd: process.cwd(), env: { ...process.env, SEKUNDANTEN_STATE_DIR: join(f.root, 'state') },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    stopOnTeardown(t, child);
    let stdout = '', stderr = '';
    const replies = [];
    let received;
    child.stdout.on('data', chunk => { stdout += chunk; });
    collectReplies(child.stdout, replies, () => received?.());
    child.stderr.on('data', chunk => { stderr += chunk; });
    // A closed baseline transport must fail the response deadline, rather than cause an unhandled EPIPE.
    child.stdin.on('error', () => {});
    const complete = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Following initialise/discovery reply missing')), testTime(10000));
      received = () => {
        if (replies.some(reply => reply.id === 2)) { clearTimeout(timer); resolve(); }
      };
    });
    const requests = [initialise, { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'support_discover', arguments: {} } }];
    child.stdin.write(Buffer.concat([Buffer.from(line), Buffer.from(requests.map(request => JSON.stringify(request)).join('\n') + '\n')]));
    await complete;
    assert.equal(child.exitCode, null);
    assert.equal(child.signalCode, null);
    assert.equal(replies.find(reply => reply.id === 1)?.result?.serverInfo?.name, 'sekundanten');
    assert.equal(methodReply(replies.find(reply => reply.id === 2)?.result).diagnostics.status, 'recorded');
    assert.equal(stdout.includes(marker), false);
    assert.equal(stderr.includes(marker), false);
    assert.equal(stderr, '');
    // Read a settled log tree: Linux's temporary claim directory may otherwise
    // disappear between recursive enumeration and reading its contents.
    const closed = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
    child.stdin.end();
    assert.deepEqual(await closed, { code: 0, signal: null });
    assert.equal((await diagnosticContents(logs)).includes(marker), false);
    const errors = replies.filter(reply => reply.error);
    assert.deepEqual(errors, Array.from({ length: errorCount }, () => parseError));
    assert.equal(replies.length, errorCount + 2);
    t.diagnostic(`${name}: ${errorCount} reply/replies ${JSON.stringify(errors[0])}; initialise and discovery answered; no disclosure`);
  });
}

// Exercise the real process streams without starting application storage or diagnostics.
async function transportProbe(t, deferredSdk = false, cancellationOutcome = undefined, controlledOutput = false) {
  const child = spawn(process.execPath, ['--input-type=module', '--eval', `
    import { StdioTransport } from './dist/stdio-transport.js';
    import { PassThrough, setDefaultHighWaterMark } from 'node:stream';
    // Exercise a native read chunk larger than the framing watermark on every
    // platform, as in Windows pipes. Watermarks are thresholds, not chunk limits.
    if (${controlledOutput}) setDefaultHighWaterMark(false, 16 * 1024);
    const nativeOutput = process.stdout;
    if (${controlledOutput}) Object.defineProperty(process, 'stdout', { configurable: true, value: new PassThrough({ highWaterMark: 64 * 1024 }) });
    const transport = new StdioTransport();
    let accepted = 0, answered = 0, completed = 0, cancelled = 0, maximumUnanswered = 0, ordered = true;
    let live = 0, maximumLive = 0, serverAnswered = 0, inputBytes = 0, maximumInputChunkBytes = 0;
    let server, maximumPending = 0, ninthRuns = 0, nativePushedBytes = 0;
    const pushInput = process.stdin.push;
    process.stdin.push = function(chunk, ...args) {
      if (chunk !== null) {
        const length = typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.byteLength;
        nativePushedBytes += length; maximumInputChunkBytes = Math.max(maximumInputChunkBytes, length);
      }
      return pushInput.call(this, chunk, ...args);
    };
    process.stdin.on('data', chunk => { inputBytes += chunk.length; });
    let release;
    if (${deferredSdk}) {
      const { Server } = await import('@modelcontextprotocol/sdk/server/index.js');
      const { PingRequestSchema, EmptyResultSchema } = await import('@modelcontextprotocol/sdk/types.js');
      const deferred = new Promise(resolve => { release = resolve; });
      server = new Server({ name: 'stdio-test', version: '1' });
      server.startProbeRequest = () => server.request({ method: 'ping' }, EmptyResultSchema).then(() => { serverAnswered++; });
      server.setRequestHandler(PingRequestSchema, async (_request, extra) => {
        if (extra.requestId === 9) ninthRuns++;
        if (${Boolean(cancellationOutcome)} && !_request.params?._meta?.defer) return {};
        accepted++;
        live++;
        maximumLive = Math.max(maximumLive, live);
        extra.signal.addEventListener('abort', () => { cancelled++; live--; }, { once: true });
        ordered = ordered && extra.requestId === accepted;
        maximumUnanswered = Math.max(maximumUnanswered, accepted - answered);
        await deferred;
        completed++;
        if (!extra.signal.aborted) live--;
        if (${cancellationOutcome === 'error'}) throw new Error('Fabricated deferred failure');
        return {};
      });
      const send = transport.send.bind(transport);
      transport.send = message => {
        if ('result' in message || 'error' in message) answered++;
        return send(message);
      };
      await server.connect(transport);
    } else transport.onmessage = async message => {
      await Promise.resolve();
      if (message.id !== undefined) await transport.send({ jsonrpc: '2.0', id: message.id, result: message.params ?? {} });
    };
    process.on('message', async command => {
      if (command === 'fill-output') void transport.send({ jsonrpc: '2.0', method: 'fixture/pressure', params: { data: 'x'.repeat(64 * 1024) } });
      // Model one legal native chunk crossing the watermark, without depending
      // on how the host pipe happens to divide the same bytes into reads.
      if (command && typeof command === 'object' && command.inputChunk) process.stdin.push(Buffer.from(command.inputChunk));
      if (command === 'read-output') { process.stdout.pipe(nativeOutput); return; }
      if (command === 'pause-input') process.stdin.pause();
      if (command === 'read-ahead') process.stdin.read(0);
      if (command === 'release') release();
      if (command === 'server-request') void server.startProbeRequest();
      if (command === 'stdin-error') process.stdin.emit('error', new Error('Fabricated input failure'));
      if (command === 'framing-error') transport.input.emit('error', new Error('Fabricated framing failure'));
      if (command === 'stale-reply') {
        // Freeze output at the first drain, then model cancellation and id reuse
        // before the old send resumes on the next drain.
        let blocked = true;
        Object.defineProperty(process.stdout, 'writableNeedDrain', { configurable: true, get: () => blocked });
        const old = transport.send({ jsonrpc: '2.0', id: 1, result: { old: true } });
        transport.onmessage(${JSON.stringify(cancel(1))});
        await new Promise(resolve => setImmediate(resolve));
        transport.onmessage({ jsonrpc: '2.0', id: 1, method: 'ping', params: { _meta: { defer: true } } });
        blocked = false;
        process.stdout.emit('drain');
        void old;
      }
      if (command === 'duplicate-close') {
        Object.defineProperty(process.stdout, 'writableNeedDrain', { configurable: true, get: () => true });
        transport.onmessage({ jsonrpc: '2.0', id: 1, method: 'ping' });
        void transport.close();
        delete process.stdout.writableNeedDrain;
      }
      process.send({
        accepted, completed, cancelled, live, maximumLive, maximumPending, ninthRuns, serverAnswered, inputBytes, unanswered: accepted - answered, maximumUnanswered, ordered,
        inFlight: transport.pending.size,
        pending: [...transport.pending.keys()],
        drainListeners: process.stdout.listenerCount('drain'),
        queued: process.stdout.writableLength,
        highWaterMark: process.stdout.writableHighWaterMark,
        blocked: process.stdout.writableNeedDrain,
        ended: process.stdin.readableEnded,
        paused: process.stdin.isPaused(),
        buffered: process.stdin.readableLength,
        inputHighWaterMark: process.stdin.readableHighWaterMark,
        maximumInputChunkBytes, nativePushedBytes,
        framingNeedDrain: transport.input.writableNeedDrain,
        framingQueued: transport.input.writableLength,
        framingHighWaterMark: transport.input.writableHighWaterMark,
      });
    });
    if (!${deferredSdk}) await transport.start();
    const receive = transport.onmessage;
    transport.onmessage = message => {
      receive(message);
      maximumPending = Math.max(maximumPending, transport.pending.size);
    };
    process.send({ ready: true });
  `], { cwd: process.cwd(), stdio: ['pipe', 'pipe', 'pipe', 'ipc'] });
  stopOnTeardown(t, child);
  let stderr = '', pending = () => '';
  const replies = [];
  child.stderr.on('data', chunk => { stderr += chunk; });
  child.stdin.on('error', () => {});
  await new Promise((resolve, reject) => {
    child.once('message', resolve);
    child.once('error', reject);
  });
  return {
    child, replies,
    read() {
      pending = collectReplies(child.stdout, replies);
      if (controlledOutput) child.send('read-output');
    },
    sample(command = 'sample') {
      return new Promise((resolve, reject) => {
        const finish = (error, value) => {
          clearTimeout(timer);
          child.off('message', received); child.off('error', failed); child.off('exit', exited);
          if (error) reject(error); else resolve(value);
        };
        const received = value => finish(undefined, value), failed = error => finish(error);
        const exited = () => finish(new Error('Transport probe exited before replying'));
        const timer = setTimeout(() => finish(new Error('Transport probe sample deadline exceeded')), testTime(5000));
        child.once('message', received); child.once('error', failed); child.once('exit', exited);
        child.send(command, error => { if (error) failed(error); });
      });
    },
    check() { assert.equal(stderr, ''); assert.equal(pending(), ''); },
  };
}

test('native input chunk accounting includes paused read-ahead before any data event',async t=>{
  const probe=await transportProbe(t,false,undefined,true);
  await probe.sample('pause-input');
  probe.child.stdin.write(Buffer.alloc(256*1024,65));
  await probe.sample('read-ahead');
  let held;
  await until(async()=>{held=await probe.sample();return held.buffered>0;});
  assert.equal(held.paused,true);assert.equal(held.inputBytes,0,'No data event has consumed the retained bytes');
  assert.ok(held.maximumInputChunkBytes>0,'Account for the native chunk at push, before data consumption');
  assert.ok(held.buffered<=held.inputHighWaterMark+held.maximumInputChunkBytes);
  probe.check();
});

async function until(predicate, milliseconds = testTime(20000)) {
  const deadline = Date.now() + milliseconds;
  while (!await predicate()) {
    assert.ok(Date.now() < deadline, 'Transport response deadline exceeded');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

function responseDeadline() {
  const deadline=Date.now()+testTime(40_000);
  return predicate=>until(predicate,Math.max(1,deadline-Date.now()));
}

async function settledInput(probe,ready,within=until,submittedBytes=undefined) {
  let previous,current;
  try {
    await within(async()=>{
      current=await probe.sample();
      assertInputBounds(current);
      if(submittedBytes!==undefined) assert.ok(current.nativePushedBytes<=submittedBytes, 'Native input exceeded the submitted byte budget');
      // needDrain stays latched until the writable queue empties: a paused
      // short chunk need not fill either watermark. Native read-ahead may
      // still arrive, so settle transport consumption, not the raw queue size.
      const retained=current.buffered>0||current.framingQueued>0;
      if(!ready(current)||!current.paused||!current.framingNeedDrain||!retained){previous=undefined;return false;}
      const stable=previous&&['inputBytes','framingQueued','queued'].every(field=>current[field]===previous[field]);
      previous=current;return stable;
    });
  } catch (error) {
    error.message += `; last input observation: ${JSON.stringify(current)}`;
    error.lastInputObservation = current;
    throw error;
  }
  return current;
}

/** Unlike until(), give a reply time to arrive without failing; the caller asserts the outcome. */
async function settle(predicate, milliseconds) {
  const deadline = Date.now() + testTime(milliseconds);
  while (!predicate() && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

async function fillRequestCapacity(probe) {
  const ids = Array.from({ length: 8 }, (_, i) => i + 1);
  writeMessages(probe.child.stdin, ids.map(id => ({
    jsonrpc: '2.0', id, method: 'ping', params: { _meta: { defer: true } },
  })));
  await until(async () => (await probe.sample()).accepted === 8);
  return ids;
}

function assertInputBounds(sample) {
  // Preserve both original upper bounds, including one legal native overshoot.
  assert.ok(sample.buffered <= sample.inputHighWaterMark + sample.maximumInputChunkBytes,
    'Input buffering exceeded the watermark plus one native chunk');
  assert.ok(sample.framingQueued <= sample.framingHighWaterMark + sample.maximumInputChunkBytes,
    'Framing buffering exceeded the watermark plus one native chunk');
  assert.equal(sample.nativePushedBytes, sample.inputBytes + sample.buffered,
    'Every native byte must be consumed by data events or retained in raw input');
}

async function assertInputSuspended(probe, held) {
  assert.equal(held.paused, true, 'Input did not pause under output pressure');
  assert.ok(held.buffered > 0 || held.framingQueued > 0, 'Input was not suspended');
  assert.ok(held.maximumInputChunkBytes > 0);
  assertInputBounds(held);
  const stable = await probe.sample();
  assert.equal(stable.paused, true);
  assertInputBounds(stable);
  for (const field of ['inputBytes', 'framingQueued', 'queued']) {
    assert.equal(stable[field], held[field], `${field} grew while output remained blocked`);
  }
  // A late kernel read may fill raw stdin after the first IPC barrier. It must
  // account exactly for that growth, while no data event or frame is consumed.
  assert.equal(stable.buffered - held.buffered, stable.nativePushedBytes - held.nativePushedBytes);
}

function shortPausedInput() {
  return { paused: true, blocked: true, ended: false, framingNeedDrain: true,
    inputBytes: 146944, nativePushedBytes: 146944, buffered: 0, inputHighWaterMark: 65536,
    maximumInputChunkBytes: 31488, framingQueued: 10496, framingHighWaterMark: 16384,
    queued: 65564, highWaterMark: 65536 };
}

test('pressure barrier accepts a latched drain below both watermarks without waiting for impossible fullness', async () => {
  const held = shortPausedInput(), probe = { sample: async () => ({ ...held }) };
  const boundedSamples = async predicate => {
    for (let count = 0; count < 3; count++) if (await predicate()) return;
    assert.fail('A paused short chunk never becomes full while output remains blocked');
  };
  assert.deepEqual(await settledInput(probe, sample => sample.blocked, boundedSamples), held);
});

test('pressure barrier requires framing backpressure as well as a paused stream', async () => {
  const held = { ...shortPausedInput(), framingNeedDrain: false };
  await assert.rejects(settledInput({ sample: async () => held }, sample => sample.blocked, async predicate => {
    for (let count = 0; count < 3; count++) if (await predicate()) return;
    throw new Error('Fabricated finite barrier refusal');
  }), /Fabricated finite barrier refusal/);
});

test('suspended input accounts for a late native chunk without consuming another byte', async () => {
  const held = shortPausedInput();
  const late = { ...held, buffered: 31488, nativePushedBytes: held.nativePushedBytes + 31488 };
  await assertInputSuspended({ sample: async () => late }, held);
});

for (const fault of ['consumed', 'unaccounted', 'held-unaccounted', 'raw-bound', 'framing-bound', 'framing-growth', 'output-growth'])
  test(`suspended input rejects ${fault} despite a paused stream`, async () => {
    const held = shortPausedInput(), late = { ...held };
    if (fault === 'consumed') { late.inputBytes++; late.nativePushedBytes++; }
    if (fault === 'unaccounted') late.buffered++;
    if (fault === 'held-unaccounted') { held.nativePushedBytes++; late.nativePushedBytes++; }
    if (fault === 'raw-bound') { late.buffered = late.inputHighWaterMark + late.maximumInputChunkBytes + 1; late.nativePushedBytes += late.buffered; }
    if (fault === 'framing-bound') { held.framingQueued = held.framingHighWaterMark + held.maximumInputChunkBytes + 1; late.framingQueued = held.framingQueued; }
    if (fault === 'framing-growth') late.framingQueued++;
    if (fault === 'output-growth') late.queued++;
    await assert.rejects(assertInputSuspended({ sample: async () => late }, held));
  });

test('output pressure retains a complete native chunk in framing even when the raw input queue is empty', { timeout: testTime(10_000) }, async t => {
  const probe = await transportProbe(t, false, undefined, true);
  assert.equal((await probe.sample('fill-output')).blocked, true);
  const following = JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'ping' }) + ' '.repeat(128 * 1024) + '\n';
  await probe.sample({ inputChunk: following });
  const held = await settledInput(probe, sample => sample.blocked, predicate => until(predicate, 1000));
  assert.equal(held.buffered, 0);
  assert.ok(held.framingQueued >= held.framingHighWaterMark);
  await assertInputSuspended(probe, held);
  probe.child.stdin.end(); probe.read();
  await until(() => probe.replies.some(reply => reply.id === 99));
  await until(async () => (await probe.sample()).ended);
  assert.equal(probe.replies.length, 2);
  assert.equal(probe.replies[0].method, 'fixture/pressure');
  assert.deepEqual(probe.replies[1], { jsonrpc: '2.0', id: 99, result: {} });
  probe.check();
});

for (const kind of ['parse errors', 'SDK replies']) {
  test(`stdio bounds ${kind} under asynchronous output pressure, then delivers every pending line`, { timeout: testTime(45000) }, async t => {
    const within=responseDeadline();
    // Windows stdout pipes block the event loop synchronously. A controlled
    // asynchronous stream permits queue observations on every platform.
    const probe = await transportProbe(t, false, undefined, true);
    let count = 0;
    const line = kind === 'parse errors' ? '\n' : '{"jsonrpc":"2.0","id":7,"method":"ping"}\n';
    // A bounded trailing request keeps unread stdin beyond the framing queue,
    // without adding hundreds of thousands of output writes.
    const following = JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'ping' }) + ' '.repeat(4 * probe.child.stdin.writableHighWaterMark) + '\n';
    let blocked;
    // Fill the controlled stream until pressure is observed, rather than require a
    // platform-dependent 200,000-line throughput within the response deadline.
    await within(async () => {
      blocked = await probe.sample();
      if (blocked.blocked) return true;
      assert.ok(count < 200000, 'Output did not apply pressure');
      probe.child.stdin.write(line.repeat(256)); count += 256;
      return false;
    });
    probe.child.stdin.end(following);
    // Pausing a native pipe can stop its reads below the watermark. Explicit
    // read-ahead keeps it paused and fills it, unless all finite input arrived.
    await probe.sample('read-ahead');
    const submittedBytes=count*Buffer.byteLength(line)+Buffer.byteLength(following);
    const held = await settledInput(probe,sample=>sample.blocked,within,submittedBytes);
    t.diagnostic(`${kind}: ${JSON.stringify(held)}; input lines=${count}`);
    assert.ok(held.queued <= held.highWaterMark + 76, `Output queue grew to ${held.queued} bytes`);
    assert.equal(held.queued, blocked.queued, 'Output queue grew while blocked');
    assert.equal(held.ended, false, 'Input was consumed despite output pressure');
    await assertInputSuspended(probe, held);
    probe.read();
    await within(() => probe.replies.some(reply => reply.id === 99));
    await within(async () => (await probe.sample()).ended);
    assert.equal(probe.replies.length, count + 1);
    if (kind === 'parse errors') {
      for (const reply of probe.replies.slice(0, count)) {
        assert.deepEqual(reply, parseError);
      }
    } else {
      assert.equal(probe.replies.filter(reply => reply.id === 7 && reply.result).length, count);
    }
    assert.deepEqual(probe.replies.at(-1), { jsonrpc: '2.0', id: 99, result: {} });
    probe.check();
    t.diagnostic(`${kind}: ${count} replies exactly once; following ping answered`);
  });
}

test('stdio bounds deferred SDK handlers and resumes every suspended request', { timeout: testTime(45000) }, async t => {
  const within=responseDeadline();
  const probe = await transportProbe(t, true, undefined, true);
  let count = 0;
  const batch = size => {
    const lines = [];
    for (let end = count + size; count < end;) {
      const id = ++count;
      // Neither notifications nor malformed lines may retain a request slot.
      if (id % 50 === 0) lines.push('{"jsonrpc":"2.0","method":"notifications/initialized"}', '');
      lines.push(JSON.stringify({ jsonrpc: '2.0', id, method: 'ping' }));
    }
    probe.child.stdin.write(lines.join('\n') + '\n');
  };
  // More than the look-ahead budget, so stdin really has suspended input.
  batch(5000);
  const held = await settledInput(probe,sample=>sample.accepted===8,within);
  await probe.sample('release');
  // Under load, samples can run ahead of reply generation. Wait for observed
  // pressure within a time limit rather than treating the input count as a clock.
  await within(async () => {
    if ((await probe.sample()).blocked) return true;
    batch(250);
    return false;
  });
  const blocked = await settledInput(probe,sample=>sample.blocked,within);
  t.diagnostic(`deferred SDK: held=${JSON.stringify(held)}; released=${JSON.stringify(blocked)}`);
  assert.ok(held.accepted <= 8, `Accepted ${held.accepted} deferred requests before any reply`);
  assert.equal(held.unanswered, held.accepted);
  assert.equal(held.queued, 0);
  assert.equal(held.paused, true, 'Input did not pause at the request bound');
  assert.ok(held.buffered > 0 || held.framingQueued > 0, 'Input was not suspended');
  assert.ok(blocked.maximumUnanswered <= 8);
  assert.ok(blocked.queued <= blocked.highWaterMark + 76, `Output queue grew to ${blocked.queued} bytes`);
  assert.ok(blocked.drainListeners <= 2, 'Concurrent sends installed drain listeners');
  await assertInputSuspended(probe, blocked);
  probe.check();
  probe.read();
  await within(() => probe.replies.filter(reply => reply.id !== null).length === count);
  probe.child.stdin.end(JSON.stringify({ jsonrpc: '2.0', id: count + 1, method: 'ping' }) + '\n');
  await within(() => probe.replies.some(reply => reply.id === count + 1));
  await within(async () => (await probe.sample()).ended);
  const ids = probe.replies.filter(reply => reply.id !== null).map(reply => reply.id);
  assert.equal(ids.length, count + 1);
  assert.equal(new Set(ids).size, count + 1, 'A request received duplicate replies');
  assert.deepEqual([...ids].sort((a, b) => a - b), Array.from({ length: count + 1 }, (_, i) => i + 1));
  const errors = probe.replies.filter(reply => reply.id === null);
  assert.equal(errors.length, Math.floor(count / 50));
  for (const error of errors) assert.deepEqual(error, parseError);
  assert.equal((await probe.sample()).ordered, true, 'Valid requests were forwarded out of order');
  probe.check();
  t.diagnostic(`deferred SDK: ${count} distinct replies exactly once, ${errors.length} parse errors, following ping answered; stderr empty`);
});

test('native stdout resumes after the client stops reading without requiring child telemetry', { timeout: testTime(30000) }, async t => {
  const probe = await transportProbe(t);
  const count = 4000, padding = 'x'.repeat(512);
  const lines = Array.from({ length: count }, (_, index) => JSON.stringify({
    jsonrpc: '2.0', id: index + 1, method: 'ping', params: { padding },
  })).join('\n') + '\n';
  let inputFinished = false;
  probe.child.stdin.end(lines, () => { inputFinished = true; });
  // The parent owns the pause and resume. On Windows a synchronous native pipe
  // write can prevent the child's event loop from answering an IPC sample.
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(inputFinished, false, 'The unread output did not suspend the input workload');
  probe.read();
  await until(() => probe.replies.length === count);
  await until(async () => (await probe.sample()).ended);
  assert.deepEqual(probe.replies.map(reply => reply.id), Array.from({ length: count }, (_, index) => index + 1));
  assert.ok(probe.replies.every(reply => reply.result?.padding === padding));
  probe.check();
});

test('stdio forwards cancellations at full capacity before a following ping', { timeout: testTime(15000) }, async t => {
  const probe = await transportProbe(t, true, 'result');
  probe.read();
  const ids = await fillRequestCapacity(probe);
  writeMessages(probe.child.stdin, [...ids.map(cancel), { jsonrpc: '2.0', id: 'following', method: 'ping' }]);
  await settle(() => probe.replies.some(reply => reply.id === 'following'), 3000);
  const held = await probe.sample();
  t.diagnostic(`full-capacity cancellation: ${JSON.stringify(held)}; replies=${probe.replies.length}`);
  assert.equal(held.cancelled, 8, 'Full request capacity blocked cancellation delivery');
  assert.equal(held.completed, 0);
  assert.equal(held.inFlight, 0);
  assert.equal(held.maximumLive, 8);
  assert.deepEqual(probe.replies, [{ jsonrpc: '2.0', id: 'following', result: {} }]);
  await probe.sample('release');
  await until(async () => (await probe.sample()).completed === 8);
  assert.equal(probe.replies.length, 1);
  probe.check();
});

for (const [name, line, error] of [
  ['a duplicate pending id', { jsonrpc: '2.0', id: 1, method: 'ping' }, invalidRequest],
  ['a null request id', { jsonrpc: '2.0', id: null, method: 'ping' }, parseError],
  ['a wrong JSON-RPC version', { jsonrpc: '1.0', id: 9, method: 'ping' }, parseError],
]) {
  test(`stdio passes ${name} at full capacity before cancellations and a following ping`, { timeout: testTime(15000) }, async t => {
    const probe = await transportProbe(t, true, 'result');
    probe.read();
    const ids = await fillRequestCapacity(probe);
    assert.equal((await probe.sample()).inFlight, 8);
    writeMessages(probe.child.stdin, [line, ...ids.map(cancel), { jsonrpc: '2.0', id: 'following', method: 'ping' }]);
    await settle(() => probe.replies.some(reply => reply.id === 'following'), 3000);
    const held = await probe.sample();
    t.diagnostic(`${name} at full capacity: ${JSON.stringify(held)}; replies=${JSON.stringify(probe.replies)}`);
    assert.equal(held.cancelled, 8, 'The line at full capacity blocked cancellation delivery');
    assert.equal(held.accepted, 8, 'The rejected line acquired a request slot');
    assert.equal(held.completed, 0, 'Deferred work completed before the following ping');
    assert.equal(held.live, 0);
    assert.equal(held.inFlight, 0);
    assert.equal(held.maximumLive, 8);
    const expected = [error, { jsonrpc: '2.0', id: 'following', result: {} }];
    assert.deepEqual(probe.replies, expected);
    await probe.sample('release');
    await until(async () => (await probe.sample()).completed === 8);
    probe.child.stdin.write('{"jsonrpc":"2.0","id":"after-release","method":"ping"}\n');
    await until(() => probe.replies.some(reply => reply.id === 'after-release'));
    assert.deepEqual(probe.replies, [...expected, { jsonrpc: '2.0', id: 'after-release', result: {} }],
      'A cancelled original request replied after deferred release');
    probe.check();
  });
}

test('stdio rejects an immediate duplicate before cancellation for 100 repeated request ids', { timeout: testTime(15000) }, async t => {
  const probe = await transportProbe(t, true, 'result');
  probe.read();
  const count = 100;
  for (let iteration = 0; iteration < count; iteration++) {
    writeMessages(probe.child.stdin, [
      { jsonrpc: '2.0', id: 1, method: 'ping', params: { _meta: { defer: true } } },
      { jsonrpc: '2.0', id: 1, method: 'ping' },
    ]);
    await until(() => probe.replies.filter(reply => reply.id === 1).length === iteration + 1);
    assert.equal((await probe.sample()).inFlight, 1, 'The duplicate reply released the original slot');
    const barrier = `barrier-${iteration}`;
    writeMessages(probe.child.stdin, [cancel(1), { jsonrpc: '2.0', id: barrier, method: 'ping' }]);
    await until(() => probe.replies.some(reply => reply.id === barrier));
  }
  const held = await probe.sample();
  t.diagnostic(`repeated duplicate cancellation: ${JSON.stringify(held)}; replies=${probe.replies.length}`);
  assert.ok(held.maximumLive <= 8, `Duplicate ids bypassed the bound: ${held.maximumLive} live handlers`);
  assert.equal(held.accepted, count);
  assert.equal(held.cancelled, count);
  assert.equal(held.completed, 0);
  assert.equal(held.live, 0);
  assert.equal(held.inFlight, 0);
  assert.deepEqual(held.pending, []);
  assert.deepEqual(probe.replies.filter(reply => reply.id === 1), Array.from({ length: count }, () => invalidRequest));
  assert.equal(probe.replies.length, count * 2);
  await probe.sample('release');
  await until(async () => (await probe.sample()).completed === count);
  probe.child.stdin.write('{"jsonrpc":"2.0","id":"following","method":"ping"}\n');
  await until(() => probe.replies.some(reply => reply.id === 'following'));
  assert.equal(probe.replies.length, count * 2 + 1, 'A cancelled original request replied');
  probe.check();
});

for (const outcome of ['result', 'error']) {
  test(`stdio releases cancelled SDK requests before their deferred ${outcome}`, { timeout: testTime(15000) }, async t => {
    const probe = await transportProbe(t, true, outcome);
    probe.read();
    const ids = Array.from({ length: 12 }, (_, i) => i % 2 ? `cancel-${i}` : i + 1);
    const lines = [];
    for (const id of ids) {
      lines.push({ jsonrpc: '2.0', id, method: 'ping', params: { _meta: { defer: true } } }, cancel(id));
    }
    lines.push({ jsonrpc: '2.0', id: 'following', method: 'ping' });
    writeMessages(probe.child.stdin, lines);
    await settle(() => probe.replies.some(reply => reply.id === 'following'), 5000);
    const held = await probe.sample();
    assert.ok(probe.replies.some(reply => reply.id === 'following'),
      `Following ping missing: accepted=${held.accepted}, cancelled=${held.cancelled}, inFlight=${held.inFlight}`);
    assert.equal(held.accepted, ids.length);
    assert.equal(held.cancelled, ids.length);
    assert.equal(held.completed, 0);
    assert.equal(held.inFlight, 0);
    await probe.sample('release');
    await until(async () => (await probe.sample()).completed === ids.length);
    assert.deepEqual(probe.replies, [{ jsonrpc: '2.0', id: 'following', result: {} }]);
    probe.check();
    t.diagnostic(`${ids.length} cancelled requests completed with ${outcome}; no cancelled replies; following ping answered; no slots retained`);
  });
}

test('stdio cancellation releases only the matching live SDK slot once', { timeout: testTime(15000) }, async t => {
  const probe = await transportProbe(t, true, 'result');
  probe.read();
  const lines = [
    { id: 1, method: 'ping', params: { _meta: { defer: true } } },
    { id: 1, method: 'ping', params: { _meta: { defer: true } } },
    { id: '1', method: 'ping', params: { _meta: { defer: true } } },
    { id: 0, method: 'ping', params: { _meta: { defer: true } } },
    { id: '', method: 'ping', params: { _meta: { defer: true } } },
    ...[
      { requestId: 1 }, { requestId: 1 }, { requestId: 'unknown' },
      {}, { requestId: true }, { requestId: '1', reason: 42 },
      { requestId: 0 }, { requestId: '' },
    ].map(params => ({ method: 'notifications/cancelled', params })),
    { id: 'barrier', method: 'ping' },
  ];
  writeMessages(probe.child.stdin, lines.map(line => ({ jsonrpc: '2.0', ...line })));
  await until(() => probe.replies.some(reply => reply.id === 'barrier'));
  const held = await probe.sample();
  assert.equal(held.cancelled, 1);
  assert.equal(held.inFlight, 3, 'Repeated, unknown or invalid cancellation freed another slot');
  assert.equal(held.pending.length, 3);
  assert.deepEqual(probe.replies.filter(reply => reply.id === 1), [invalidRequest]);
  writeMessages(probe.child.stdin, [
    { jsonrpc: '2.0', id: 1, method: 'ping', params: { _meta: { defer: true } } },
    cancel(1), cancel(1),
    { jsonrpc: '2.0', id: 'reused', method: 'ping' },
  ]);
  await until(() => probe.replies.some(reply => reply.id === 'reused'));
  const reused = await probe.sample();
  assert.equal(reused.cancelled, 2);
  assert.equal(reused.inFlight, 3, 'Cancellation of a reused id released another request too');
  await probe.sample('release');
  await until(() => probe.replies.length === 6);
  const completed = await probe.sample();
  assert.equal(completed.inFlight, 0);
  assert.deepEqual(completed.pending, []);
  assert.deepEqual(probe.replies.map(reply => reply.id).sort(), ['', 0, 1, '1', 'barrier', 'reused'].sort());
  // Late cancellation after a reply must leave following request capacity intact.
  writeMessages(probe.child.stdin, [
    { jsonrpc: '2.0', id: 1, method: 'ping' }, cancel(1), { jsonrpc: '2.0', id: 'last', method: 'ping' },
  ]);
  await until(() => probe.replies.some(reply => reply.id === 'last'));
  assert.equal((await probe.sample()).inFlight, 0);
  probe.check();
});

for (const name of ['multi-byte character', 'CRLF', 'truncated final fragment', 'oversize line across writes']) {
  test(`stdio frames a split ${name}`, { timeout: testTime(15000) }, async t => {
    const probe = await transportProbe(t);
    probe.read();
    const ping = Buffer.from('{"jsonrpc":"2.0","id":9,"method":"ping","params":{"probe":"😀"}}\r\n');
    if (name === 'multi-byte character' || name === 'CRLF') {
      const split = name === 'CRLF' ? ping.length - 1 : ping.indexOf(Buffer.from('😀')) + 2;
      probe.child.stdin.write(ping.subarray(0, split));
      await until(async () => {
        const sample = await probe.sample();
        return sample.inputBytes === split && sample.framingQueued === 0;
      }, testTime(5000));
      assert.equal(probe.replies.length, 0, 'Incomplete line was delivered early');
      probe.child.stdin.end(ping.subarray(split));
      await until(() => probe.replies.length === 1);
      assert.deepEqual(probe.replies, [{ jsonrpc: '2.0', id: 9, result: { probe: '😀' } }]);
    } else {
      if (name === 'oversize line across writes') {
        probe.child.stdin.write('x'.repeat(limit - 1));
        await until(async () => {
          const sample = await probe.sample();
          return sample.inputBytes === limit - 1 && sample.framingQueued === 0;
        }, testTime(5000));
        assert.equal(probe.replies.length, 0);
        probe.child.stdin.write('xx');
        await until(() => probe.replies.length === 1);
        probe.child.stdin.end(Buffer.concat([Buffer.from('discarded\n'), ping]));
      } else {
        probe.child.stdin.end(Buffer.concat([ping, Buffer.from('{"jsonrpc":')]));
      }
      await until(() => probe.replies.length === 2);
      assert.equal(probe.replies.filter(reply => reply.id === 9 && reply.result).length, 1);
      assert.deepEqual(probe.replies.filter(reply => reply.error), [parseError]);
    }
    await until(async () => (await probe.sample()).ended);
    probe.check();
  });
}


test('stdio forwards cancellations behind a waiting ninth request', { timeout: testTime(15000) }, async t => {
  const probe = await transportProbe(t, true, 'result');
  probe.read();
  const ids = await fillRequestCapacity(probe);
  writeMessages(probe.child.stdin, [
    { jsonrpc: '2.0', id: 9, method: 'ping' },
    ...ids.map(cancel),
    { jsonrpc: '2.0', id: 'following', method: 'ping' },
  ]);
  await settle(() => probe.replies.some(reply => reply.id === 'following'), 1500);
  const held = await probe.sample();
  assert.equal(held.cancelled, 8, 'A waiting request blocked later cancellations');
  assert.deepEqual(probe.replies.map(reply => reply.id), [9, 'following']);
  assert.equal(held.inFlight, 0);
  assert.ok(held.maximumLive <= 8);
  assert.equal(held.maximumPending, 8);
  probe.check();
});

for (const [name, requestId, expectedRuns] of [
  ['a held request', 9, 0],
  ['an unknown request', 'unknown', 1],
]) {
  test(`stdio cancellation of ${name} before a slot frees preserves following delivery`, { timeout: testTime(15000) }, async t => {
    const probe = await transportProbe(t, true, 'result');
    probe.read();
    await fillRequestCapacity(probe);
    writeMessages(probe.child.stdin, [
      { jsonrpc: '2.0', id: 9, method: 'ping' },
      cancel(requestId),
      // Release just one slot, leaving the other seven handlers deferred.
      cancel(1),
      { jsonrpc: '2.0', id: 'following', method: 'ping' },
    ]);
    await until(() => probe.replies.some(reply => reply.id === 'following'));
    const held = await probe.sample();
    t.diagnostic(`${name}: ninth handler runs=${held.ninthRuns}; replies=${JSON.stringify(probe.replies)}`);
    assert.equal(held.ninthRuns, expectedRuns, 'Cancellation did not preserve the held request outcome');
    assert.deepEqual(probe.replies, [
      ...(expectedRuns ? [{ jsonrpc: '2.0', id: 9, result: {} }] : []),
      { jsonrpc: '2.0', id: 'following', result: {} },
    ]);
    assert.equal(held.cancelled, 1);
    assert.equal(held.inFlight, 7);
    assert.equal(held.completed, 0);
    await probe.sample('release');
    await until(async () => (await probe.sample()).completed === 8);
    // A later reply is a barrier after all deferred handlers have finished.
    writeMessages(probe.child.stdin, [{ jsonrpc: '2.0', id: 'after-release', method: 'ping' }]);
    await until(() => probe.replies.some(reply => reply.id === 'after-release'));
    assert.equal((await probe.sample()).ninthRuns, expectedRuns);
    assert.equal(probe.replies.filter(reply => reply.id === 9).length, expectedRuns);
    probe.check();
  });
}

test('stdio forwards a server request response behind a waiting request', { timeout: testTime(15000) }, async t => {
  const probe = await transportProbe(t, true, 'result');
  probe.read();
  await fillRequestCapacity(probe);
  await probe.sample('server-request');
  await until(() => probe.replies.some(reply => reply.method === 'ping'));
  const request = probe.replies.find(reply => reply.method === 'ping');
  writeMessages(probe.child.stdin, [
    { jsonrpc: '2.0', id: 9, method: 'ping' },
    { jsonrpc: '2.0', id: request.id, result: {} },
  ]);
  await until(async () => (await probe.sample()).serverAnswered === 1, testTime(5000));
  const held = await probe.sample();
  assert.equal(held.serverAnswered, 1, 'A waiting request blocked the server request response');
  assert.equal(held.inFlight, 8);
  await probe.sample('release');
  await until(() => probe.replies.some(reply => reply.id === 9 && reply.result));
  probe.check();
});

test('stdio fills the waiting FIFO to its byte budget then stops input', { timeout: testTime(15000) }, async t => {
  const probe = await transportProbe(t, true);
  probe.read();
  await fillRequestCapacity(probe);
  const before = await probe.sample();
  const ids = Array.from({ length: 400 }, (_, i) => i + 9);
  const lines = ids.map(id => JSON.stringify({ jsonrpc: '2.0', id, method: 'ping', params: { padding: 'x'.repeat(1024) } }) + '\n');
  // A rejected marker after each request measures how many complete lines
  // were framed before the FIFO stopped input. The final marker must wait.
  probe.child.stdin.write(lines.join('\n') + '\n');
  // One chunk can be retained alongside the FIFO. All lines are fixed-size to
  // within two bytes; allow one current line beyond the byte budget.
  const currentLine = Math.max(...lines.map(line => Buffer.byteLength(line)));
  let heldLineCount = 0, fifoBytes = 0;
  while (fifoBytes < 64 * 1024) fifoBytes += Buffer.byteLength(lines[heldLineCount++]);
  let held, stable;
  await until(async () => {
    held = stable;
    stable = await probe.sample();
    // Pausing can happen before the FIFO fills. Its rejected markers prove
    // that framing reached the budget before two samples establish a hold.
    if (probe.replies.length < heldLineCount - 1 || !stable.paused) {
      stable = undefined;
      return false;
    }
    return held?.paused && stable.inputBytes === held.inputBytes;
  }, testTime(5000));
  const retained = held.inputBytes - before.inputBytes;
  assert.deepEqual(probe.replies, Array.from({ length: heldLineCount - 1 }, () => parseError),
    'Look-ahead did not stop at the first complete line crossing the FIFO budget');
  t.diagnostic(`FIFO flood: FIFO bytes=${fifoBytes}; held lines=${heldLineCount}; retained chunks and FIFO bytes=${retained}; framing chunk bytes=${held.framingQueued}; current line bytes=${currentLine}`);
  // writableLength includes the whole active chunk, including its already
  // framed prefix. Count the FIFO lines and their one-byte rejected markers
  // against all input bytes, without subtracting that overlapping chunk.
  assert.ok(retained >= fifoBytes + heldLineCount - 1,
    `Only ${retained} input bytes for ${fifoBytes} FIFO bytes and ${heldLineCount - 1} markers`);
  assert.ok(retained <= 64 * 1024 + currentLine + held.framingQueued);
  assert.equal(stable.inputBytes, held.inputBytes, 'Input grew while the FIFO was full');
  assert.equal(held.inFlight, 8);
  assert.equal(held.paused, true);
  await probe.sample('release');
  await until(() => probe.replies.length === ids.length * 2 + 8);
  assert.deepEqual(probe.replies.filter(reply => reply.id !== null).map(reply => reply.id), Array.from({ length: ids.length + 8 }, (_, i) => i + 1));
  const finished = await probe.sample();
  assert.ok(finished.maximumUnanswered <= 8);
  assert.equal(finished.maximumPending, 8);
  probe.check();
});

test('stdio keeps a reused id slot when its stale reply drains', { timeout: testTime(15000) }, async t => {
  const probe = await transportProbe(t, true, 'result');
  probe.read();
  writeMessages(probe.child.stdin, [{ jsonrpc: '2.0', id: 1, method: 'ping', params: { _meta: { defer: true } } }]);
  await until(async () => (await probe.sample()).accepted === 1);
  await probe.sample('stale-reply');
  await until(() => probe.replies.length === 1);
  const reused = await probe.sample();
  assert.equal(reused.accepted, 2);
  assert.equal(reused.cancelled, 1);
  assert.equal(reused.inFlight, 1, 'The stale reply released the reused id slot');
  assert.deepEqual(reused.pending, [1]);
  await probe.sample('release');
  await until(() => probe.replies.length === 2);
  assert.equal((await probe.sample()).inFlight, 0);
  probe.check();
});

for (const command of ['stdin-error', 'framing-error', 'duplicate-close']) {
  test(`stdio writes no parse reply for ${command}`, { timeout: testTime(15000) }, async t => {
    const probe = await transportProbe(t, true, 'result');
    probe.read();
    if (command === 'duplicate-close') {
      writeMessages(probe.child.stdin, [{ jsonrpc: '2.0', id: 1, method: 'ping', params: { _meta: { defer: true } } }]);
      await until(async () => (await probe.sample()).accepted === 1);
    }
    await probe.sample(command);
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.deepEqual(probe.replies, [], 'A non-parse failure produced a JSON-RPC line');
    probe.check();
  });
}


test('stdio rechecks queued duplicate ids at capacity and flushes held requests at EOF', { timeout: testTime(15000) }, async t => {
  const probe = await transportProbe(t, true, 'result');
  probe.read();
  await fillRequestCapacity(probe);
  const request = { jsonrpc: '2.0', id: 9, method: 'ping', params: { _meta: { defer: true } } };
  probe.child.stdin.end([request, request, cancel(1)].map(message => JSON.stringify(message)).join('\n') + '\n');
  await settle(() => probe.replies.length > 0, 1500);
  assert.deepEqual(probe.replies, [{ jsonrpc: '2.0', id: 9, error: { code: -32600, message: 'Invalid Request' } }]);
  const held = await probe.sample();
  assert.equal(held.accepted, 9, 'A queued duplicate acquired another slot');
  assert.equal(held.cancelled, 1);
  assert.equal(held.inFlight, 8);
  assert.equal(held.maximumLive, 8);
  await probe.sample('release');
  await until(() => probe.replies.length === 9);
  assert.deepEqual(probe.replies.filter(reply => reply.result).map(reply => reply.id), [2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal((await probe.sample()).inFlight, 0);
  probe.check();
});
