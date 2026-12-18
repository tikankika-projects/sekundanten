import { constants as probeFlags } from 'node:fs';
import { open as probeOpen } from 'node:fs/promises';
import { createServer as probeServer, createConnection as probeConnection } from 'node:net';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test from 'node:test';
import { createUsageLock, familyTexts, openUsageLog, resolveUsageFolders,
  usageChoiceTool, usageExportTool, usageStatusTool } from '../src/usage-log.ts';

const storeNeeds = process.platform === 'win32' ? ['an exclusive file lock'] : ['a Unix socket'];
const facilities = await probeFacilities(storeNeeds);
async function probeFacilities(needs) {
  const refused = {}, root = await realpath(await mkdtemp(join(process.platform === 'win32' ? tmpdir() : '/tmp', 'uf-')));
  try {
    if (needs.includes('a Unix socket')) {
      const server = probeServer(peer => peer.destroy()); let peer;
      try {
        const pathname = join(root, 's');
        await new Promise((resolve, reject) => { server.once('error', reject); server.listen(pathname, resolve); });
        await new Promise((resolve, reject) => {
          peer = probeConnection(pathname); peer.once('error', reject);
          peer.once('connect', () => { peer.destroy(); resolve(); });
        });
      } catch (error) { refused['a Unix socket'] = error; }
      finally {
        peer?.destroy();
        if (server.listening) await new Promise(resolve => server.close(error => { if (error) refused['a Unix socket'] = error; resolve(); }));
      }
    }
    if (needs.includes('an exclusive file lock')) {
      let file, second;
      try {
        if (process.platform === 'win32') {
          const flags = probeFlags.O_RDWR | probeFlags.O_CREAT | 0x10000000;
          file = await probeOpen(join(root, 'lock'), flags, 0o600);
          try { second = await probeOpen(join(root, 'lock'), flags, 0o600); }
          catch (error) { if (error.code !== 'EBUSY') throw error; }
        }
      } catch (error) { refused['an exclusive file lock'] = error; }
      finally {
        for (const handle of [second, file]) {
          try { await handle?.close(); } catch (error) { refused['an exclusive file lock'] ??= error; }
        }
      }
    }
  } finally { await rm(root, { recursive: true, force: true }); }
  return refused;
}
function withFacilities(needs, run, results = facilities) {
  return (...args) => {
    for (const need of needs) {
      const error = results[need];
      if (error) throw new Error(`This test needs ${need}, and this environment refused it (${error.code ?? 'no code'}). Run it outside the sandbox.`);
    }
    return run(...args);
  };
}
function facilityTest(needs, name, ...args) {
  const run = args.pop();
  return test(name, ...args, withFacilities(needs, run));
}
const storeTest = (...args) => facilityTest(storeNeeds, ...args);

const facts = { tool: 'inspect', outcome: 'ok', code: 'OK', durationMs: 2, resultBytes: 42 };
const segment = pathname => /^usage-[0-9a-f-]{36}\.jsonl$/.test(basename(pathname));
const nextTurn = () => new Promise(resolve => setImmediate(resolve));
const clocks = new WeakMap();
function controlledClock(t, timers = true) {
  let clock = clocks.get(t);
  if (!clock) {
    let time = 0, ticking = false;
    t.mock.method(performance, 'now', () => time);
    clock = {
      advance(ms) { time += ms; if (ticking) t.mock.timers.tick(ms); },
      timers() { if (!ticking) { t.mock.timers.enable({ apis: ['setTimeout'] }); ticking = true; } },
      get now() { return time; },
    };
    clocks.set(t, clock);
  }
  if (timers) clock.timers();
  return clock;
}
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
// Reach real contention, then spend the exact acquisition budget on the controlled clock.
async function underContention(t, settings, budget, start = next => createUsageLock(next).acquire(budget)) {
  const clock = controlledClock(t), reached = (() => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; })();
  let settled = false, bound = false, closed = false;
  const hooks = settings.testHooks;
  const contender = { ...settings, testHooks: { ...hooks, lockStep: async (...args) => {
    await hooks.lockStep?.(...args);
    if (args[0] === 'bound') bound = true;
    if (args[0] === 'contended') reached.resolve();
    if (args[0] === 'closed') closed = true;
  } } };
  const observed = Promise.resolve(start(contender)).then(value => { settled = true; return { value }; }, error => { settled = true; return { error }; });
  await Promise.race([reached.promise, observed.then(() => assert.fail('the operation did not reach contention'))]);
  clock.advance(budget - 1); await nextTurn();
  assert.equal(settled, false, 'contention cannot finish before its controlled budget');
  clock.advance(1); await nextTurn();
  assert.equal(settled, true, 'contention finishes at its controlled deadline');
  const outcome = await observed;
  // Expiry returns before an in-flight filesystem callback releases the claim.
  while (bound && !closed) { await nextTurn(); clock.advance(0); }
  if (outcome.error) throw outcome.error;
  return outcome.value;
}
async function atDeadline(clock, work, budget) {
  let settled = false;
  work.then(() => { settled = true; }, () => { settled = true; });
  clock.advance(budget - 1); await nextTurn();
  assert.equal(settled, false, 'the controlled deadline has not expired');
  clock.advance(1); await nextTurn();
  assert.equal(settled, true, 'the controlled deadline returns without another tick');
  return work;
}
function delayNextClaim(settings, t) {
  const clock = controlledClock(t, false);
  const previous = settings.testHooks.lockStep;
  let delayed = false;
  settings.testHooks.lockStep = async (...args) => {
    await previous?.(...args);
    if (args[0] === 'claim' && !delayed) { delayed = true; clock.advance(1500); }
  };
  return () => assert.equal(delayed, true, 'the uncontended claim reached its delay');
}
async function fixture(run) {
  // A short /tmp root keeps POSIX pathname sockets within their byte limits.
  const root = await realpath(await mkdtemp(join(process.platform === 'win32' ? tmpdir() : '/tmp', 'ul-')));
  let time = Date.parse('2026-01-31T12:34:56.789Z');
  const settings = {
    serviceName: 'Fabricated Service', serviceVersion: '1.0.0', enabled: true, explicit: true,
    toolSuffix: 'xx', usageFolderName: 'fabricated-service', tools: ['inspect'], writingTools: [],
    documentKinds: ['draft'], clients: ['fabricated-client'], outcomes: ['ok'], codes: ['OK'], fallbackCode: 'OK',
    stateDirectory: join(root, 'state'), logDirectory: join(root, 'logs'), sharing: 'per-process',
    texts: familyTexts('Fabricated Service'), now: () => time, lockWaitMs: 10000,
    testHooks: { platform: process.platform, lockPlatform: process.platform === 'win32' ? 'win32' : 'linux' },
  };
  const folders = resolveUsageFolders(settings);
  const rows = async () => {
    const names = await readdir(folders.directory).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
    const values = [];
    for (const name of names.filter(segment)) {
      values.push(...(await readFile(join(folders.directory, name), 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse));
    }
    return values;
  };
  try { await run({ settings, folders, root, rows, advance: ms => { time += ms; }, at: () => new Date(time).toISOString() }); }
  finally { await rm(root, { recursive: true, force: true }); }
}

function releaseSignal(settings, finished) {
  const closed = deferred(), previous = settings.testHooks.lockStep;
  settings.testHooks.lockStep = async (...args) => {
    await previous?.(...args);
    if (args[0] === 'closed' && finished()) closed.resolve();
  };
  return closed.promise;
}

// Wait for the asynchronous release before checking subsequent store activity.
async function released(settings) {
  return createUsageLock(settings).acquire();
}

storeTest('A6a: connection.open uses the time at session creation', async () => fixture(async ({ settings, rows, advance, at }) => {
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client'), created = at();
  advance(10_000);
  assert.equal((await session.settle(facts, [], true)).kind, 'recorded');
  const saved = await rows();
  assert.equal(saved[0].at, created);
  assert.equal(saved[1].at, at());
}));

async function sharedOpenRows(delayed = false, t) {
  return fixture(async ({ settings, folders, rows }) => {
    const checkDelay = delayed ? delayNextClaim(settings, t) : () => {};
    const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client');
    assert.notEqual(session.id, log.session('shell', 'unknown').id);
    assert.notEqual(session.id, basename(folders.directory));
    for (let i = 0; i < 3; i++) assert.equal((await session.settle(facts, [], true)).kind, 'recorded');
    const saved = await rows();
    assert.deepEqual(saved.map(row => row.kind), ['connection.open', 'call', 'call', 'call']);
    assert.ok(saved.every(row => row.session === session.id));
    checkDelay();
  });
}

storeTest('A6b: three settles share exactly one connection.open and a fresh session UUID', t => sharedOpenRows(false, t));
storeTest('delay: repeated settles survive a slow uncontended claim', { timeout: 30000 }, t => sharedOpenRows(true, t));

storeTest('A6c: a prepared zero-call session writes open and close with calls zero', async () => fixture(async ({ settings, rows }) => {
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client');
  assert.equal((await session.admit(true)).logging, true);
  await session.close('closed');
  assert.deepEqual((await rows()).map(row => row.kind), ['connection.open', 'connection.close']);
  assert.equal((await rows())[1].calls, 0);
  assert.equal((await rows())[1].end, 'closed');
}));

storeTest('A6d: close counts two pre-workspace calls and one recorded call', async () => fixture(async ({ settings, rows }) => {
  const session = (await openUsageLog(settings)).session('client', 'fabricated-client');
  for (let i = 0; i < 2; i++) assert.equal((await session.settle(facts, [], false)).kind, 'not-logged');
  assert.equal((await session.settle(facts, [], true)).kind, 'recorded');
  await session.close('lost');
  const saved = await rows();
  assert.equal(saved.filter(row => row.kind === 'call').length, 1);
  assert.equal(saved.at(-1).calls, 3);
  assert.equal(saved.at(-1).end, 'lost');
}));

storeTest('A5b: all three raw control tools write no row and count no call', async () => fixture(async ({ settings, rows }) => {
  const tools = [usageChoiceTool('xx'), usageExportTool('xx'), usageStatusTool('xx')];
  settings.tools.push(...tools); // Exclusion also applies when a service lists the controls.
  const session = (await openUsageLog(settings)).session('client', 'fabricated-client');
  await session.admit(true);
  for (const tool of tools) assert.deepEqual(await session.settle({ ...facts, tool }, [], true), { kind: 'not-logged', blocks: [] });
  assert.deepEqual(await rows(), []);
  await session.close('closed');
  assert.equal((await rows()).at(-1).calls, 0);
}));

storeTest('close counts disabled and unconfirmed calls from the connection start', async () => fixture(async ({ settings, rows }) => {
  const session = (await openUsageLog(settings)).session('client', 'fabricated-client');
  settings.enabled = false;
  await session.settle(facts, [], true);
  settings.enabled = true; settings.permission = async () => 'pending';
  await session.settle(facts, [], true);
  settings.permission = async () => 'confirmed';
  await session.settle(facts, [], true);
  await session.close('stopped');
  assert.equal((await rows()).at(-1).calls, 3);
}));

storeTest('close is idempotent, drains accepted settles and refuses later calls', async () => fixture(async ({ settings, rows }) => {
  const session = (await openUsageLog(settings)).session('client', 'fabricated-client');
  const settling = session.settle(facts, [], true), closing = session.close('closed');
  assert.equal((await settling).kind, 'recorded');
  await Promise.all([closing, session.close('lost')]);
  assert.deepEqual(await session.admit(true), { kind: 'run', logging: false });
  assert.equal((await session.settle(facts, [], true)).kind, 'not-logged');
  const saved = await rows();
  assert.deepEqual(saved.map(row => row.kind), ['connection.open', 'call', 'connection.close']);
  assert.equal(saved.at(-1).end, 'closed');
  assert.equal(saved.at(-1).calls, 1);
}));

storeTest('close is gated by readiness, enabled and permission without first-use I/O', async () => fixture(async ({ settings, root, rows }) => {
  const log = await openUsageLog(settings), first = log.session('client', 'fabricated-client');
  await first.close('unknown');
  assert.deepEqual(await readdir(root), []);
  const prepared = log.session('client', 'fabricated-client');
  await prepared.admit(true);
  const unready = log.session('client', 'fabricated-client');
  await unready.admit(false); await unready.close('closed');
  settings.enabled = false; await prepared.close('closed');
  settings.enabled = true; settings.permission = async () => 'refused';
  await log.session('client', 'fabricated-client').close('closed');
  assert.deepEqual(await rows(), []);
}));

storeTest('a new zero-call session may close against the already prepared store', async () => fixture(async ({ settings, rows }) => {
  const log = await openUsageLog(settings);
  await log.session('client', 'fabricated-client').admit(true);
  const fresh = log.session('shell', 'fabricated-client');
  await fresh.close('unknown');
  assert.deepEqual((await rows()).map(row => [row.session, row.kind]), [[fresh.id, 'connection.open'], [fresh.id, 'connection.close']]);
}));

storeTest('shutdown stops admissions synchronously, drains settles and closes each session once', async () => fixture(async ({ settings, rows }) => {
  const log = await openUsageLog(settings), a = log.session('client', 'fabricated-client'), b = log.session('shell', 'unknown');
  const settling = a.settle(facts, [], true), shutdown = log.shutdown(5000);
  assert.deepEqual(await a.admit(true), { kind: 'run', logging: false });
  assert.equal((await settling).kind, 'recorded');
  await shutdown; await log.shutdown(5000); await a.close('closed');
  const saved = await rows();
  for (const session of [a, b]) {
    const own = saved.filter(row => row.session === session.id);
    assert.equal(own.filter(row => row.kind === 'connection.open').length, 1);
    assert.equal(own.filter(row => row.kind === 'connection.close').length, 1);
    assert.equal(own.at(-1).end, 'stopped');
  }
  assert.deepEqual(await log.session('client', 'unknown').admit(true), { kind: 'run', logging: false });
  assert.equal((await a.settle(facts, [], true)).kind, 'not-logged');
}));

storeTest('A6e: a held sync expires at shutdown budget, remains uncertain and holds the lock until completion', async t => fixture(async ({ settings, rows }) => {
  const clock = controlledClock(t);
  let finishedWork = false;
  const cleaned = releaseSignal(settings, () => finishedWork);
  const entered = deferred(), held = deferred(), finished = deferred();
  settings.testHooks.sync = async (file, pathname) => {
    if (segment(pathname)) { entered.resolve(); await held.promise; finishedWork = true; }
    await file.sync();
    if (segment(pathname)) finished.resolve();
  };
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client');
  const settling = session.settle(facts, [], true);
  await Promise.race([entered.promise, settling.then(() => assert.fail('settle did not reach its held checkpoint'))]);
  try {
    await atDeadline(clock, log.shutdown(100), 100);
    assert.deepEqual(await session.admit(true), { kind: 'run', logging: false });
    assert.deepEqual(await settling, { kind: 'cannot-write', blocks: [settings.texts.stop] });
    await assert.rejects(underContention(t, settings, 500));
  } finally { held.resolve(); }
  await finished.promise;
  await cleaned;
  const release = await released(settings); await release();
  assert.equal((await rows()).filter(row => row.kind === 'connection.close').length, 0);
  assert.equal(log.state, 'unusable');
}));

storeTest('shutdown expiry cancels queued settles before any late payload', async t => fixture(async ({ settings, rows }) => {
  const clock = controlledClock(t);
  let finishedWork = false;
  const cleaned = releaseSignal(settings, () => finishedWork);
  const entered = deferred(), held = deferred();
  settings.prepare = async () => { entered.resolve(); await held.promise; finishedWork = true; };
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client');
  const first = session.settle(facts, [], true), second = session.settle(facts, [], true);
  await Promise.race([entered.promise, first.then(() => assert.fail('settle did not reach its held checkpoint'))]);
  try {
    await atDeadline(clock, log.shutdown(20), 20);
    assert.equal((await first).kind, 'cannot-write');
    assert.equal((await second).kind, 'cannot-write');
  } finally { held.resolve(); }
  await cleaned;
  const release = await released(settings); await release();
  assert.deepEqual(await rows(), []);
  await assert.rejects(readFile(join(resolveUsageFolders(settings).parent, '.usage-log-store')), { code: 'ENOENT' });
}));

storeTest('an admission awaiting preparation cannot enable logging after shutdown', async t => fixture(async ({ settings, rows }) => {
  const clock = controlledClock(t);
  const entered = deferred(), held = deferred();
  settings.prepare = async () => { entered.resolve(); await held.promise; };
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client');
  const admitting = session.admit(true);
  await Promise.race([entered.promise, admitting.then(() => assert.fail('admission did not reach preparation'))]);
  await atDeadline(clock, log.shutdown(20), 20); held.resolve();
  assert.deepEqual(await admitting, { kind: 'run', logging: false });
  assert.deepEqual(await rows(), []);
  await assert.rejects(readFile(join(resolveUsageFolders(settings).parent, '.usage-log-store')), { code: 'ENOENT' });
}));

storeTest('close is best effort and bounded by two seconds even if its sync is held', async t => fixture(async ({ settings, rows }) => {
  const clock = controlledClock(t);
  let finishedWork = false;
  const cleaned = releaseSignal(settings, () => finishedWork);
  const entered = deferred(), held = deferred();
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client');
  await session.admit(true);
  settings.testHooks.sync = async (file, pathname) => {
    if (segment(pathname)) { entered.resolve(); await held.promise; finishedWork = true; }
    await file.sync();
  };
  const closing = session.close('closed');
  await Promise.race([entered.promise, closing.then(() => assert.fail('close did not reach sync'))]);
  try {
    await atDeadline(clock, closing, 2000);
    await assert.rejects(underContention(t, settings, 500));
  } finally { held.resolve(); }
  await cleaned;
  const release = await released(settings); await release();
  assert.equal((await rows()).filter(row => row.kind === 'connection.close').length, 1);
}));

storeTest('shutdown does not wait beyond its remaining budget for a close', async t => fixture(async ({ settings }) => {
  const clock = controlledClock(t);
  const entered = deferred(), held = deferred();
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client');
  await session.admit(true);
  settings.testHooks.sync = async (file, pathname) => {
    if (segment(pathname)) { entered.resolve(); await held.promise; }
    await file.sync();
  };
  const closing = session.close('closed');
  await Promise.race([entered.promise, closing.then(() => assert.fail('close did not reach its held sync'))]);
  const stopping = log.shutdown(60);
  try {
    await atDeadline(clock, stopping, 60);
    assert.deepEqual(await session.admit(true), { kind: 'run', logging: false });
  } finally { held.resolve(); }
  await closing;
  const release = await released(settings); await release();
}));

test('zero shutdown budget stops immediately and leaves a never-prepared store absent', async () => fixture(async ({ settings, root }) => {
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client');
  await log.shutdown(0); await log.maintain(true); await session.close('closed');
  assert.deepEqual(await session.admit(true), { kind: 'run', logging: false });
  assert.equal((await session.settle(facts, [], true)).kind, 'not-logged');
  assert.deepEqual(await readdir(root), []);
}));

storeTest('a failed settle prevents best-effort close from retrying rows', async () => fixture(async ({ settings, rows }) => {
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client');
  await session.admit(true);
  settings.testHooks.sync = async () => { throw new Error('fabricated failure'); };
  assert.equal((await session.settle(facts, [], true)).kind, 'cannot-write');
  delete settings.testHooks.sync;
  await session.close('closed');
  assert.deepEqual(await rows(), []);
  assert.equal(log.state, 'unusable');
}));

storeTest('a failed close is best effort and is never retried', async () => fixture(async ({ settings, rows }) => {
  const session = (await openUsageLog(settings)).session('client', 'fabricated-client');
  await session.admit(true);
  let writes = 0;
  settings.testHooks.write = async () => { writes++; throw new Error('fabricated failure'); };
  await session.close('closed');
  delete settings.testHooks.write;
  await session.close('closed');
  assert.equal(writes, 1);
  assert.deepEqual(await rows(), []);
}));

storeTest('shutdown admits without logging while a settle is still draining', async t => fixture(async ({ settings }) => {
  const clock = controlledClock(t);
  const entered = deferred(), held = deferred();
  settings.testHooks.sync = async (file, pathname) => {
    if (segment(pathname)) { entered.resolve(); await held.promise; }
    await file.sync();
  };
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client');
  const settling = session.settle(facts, [], true);
  await Promise.race([entered.promise, settling.then(() => assert.fail('settle did not reach its held checkpoint'))]);
  const stopping = log.shutdown(5000);
  let permissions = 0;
  settings.permission = async () => { permissions++; return 'confirmed'; };
  try {
    let admitted = false;
    const admitting = session.admit(true).then(value => { admitted = true; return value; });
    await nextTurn();
    assert.equal(admitted, true, 'admission does not wait for the draining settle');
    assert.deepEqual(await admitting, { kind: 'run', logging: false });
    assert.equal(permissions, 0);
  } finally { held.resolve(); }
  await settling; await stopping;
}));

storeTest('shutdown makes later maintenance inert in an already prepared store', async () => fixture(async ({ settings }) => {
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client');
  await session.admit(true); await log.shutdown(5000);
  const io = [];
  settings.testHooks.io = (...value) => io.push(value);
  await log.maintain(true);
  assert.deepEqual(io, []);
}));

storeTest('shutdown starts the close budget after the last in-flight settle finishes', async t => fixture(async ({ settings, rows }) => {
  const clock = controlledClock(t);
  const entered = deferred(), held = deferred();
  let first = true;
  settings.testHooks.sync = async (file, pathname) => {
    if (segment(pathname) && first) { first = false; entered.resolve(); await held.promise; }
    await file.sync();
  };
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client');
  const settling = session.settle(facts, [], true);
  await Promise.race([entered.promise, settling.then(() => assert.fail('settle did not reach its held checkpoint'))]);
  const stopping = log.shutdown(4000);
  clock.advance(2100); await nextTurn(); held.resolve();
  assert.equal((await settling).kind, 'recorded');
  await stopping;
  assert.equal((await rows()).filter(row => row.kind === 'connection.close').length, 1);
}));

storeTest('expiry during the service check prevents the subsequent segment write', async t => fixture(async ({ settings, rows }) => {
  const clock = controlledClock(t);
  let finishedWork = false;
  const cleaned = releaseSignal(settings, () => finishedWork);
  const entered = deferred(), held = deferred();
  let holdNextCheck = false;
  settings.testHooks.io = (operation, pathname) => {
    if (operation === 'open' && segment(pathname)) holdNextCheck = true;
  };
  settings.check = async () => {
    if (holdNextCheck) { holdNextCheck = false; entered.resolve(); await held.promise; finishedWork = true; }
  };
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client');
  const settling = session.settle(facts, [], true);
  await Promise.race([entered.promise, settling.then(() => assert.fail('settle did not reach its held checkpoint'))]);
  try { await atDeadline(clock, log.shutdown(20), 20); assert.equal((await settling).kind, 'cannot-write'); }
  finally { held.resolve(); }
  await cleaned;
  const release = await released(settings); await release();
  assert.deepEqual(await rows(), []);
}));
